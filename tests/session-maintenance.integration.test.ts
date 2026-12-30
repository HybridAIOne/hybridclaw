/**
 * Session maintenance with nothing mocked but the model: the gateway's own
 * modules on a throwaway data dir and SQLite database, the agent worker
 * spawned by the real host runner, and the real memory tool writing the daily
 * note. The scripted model answers a flush turn either with a `memory` append
 * or with prose, as a model that mistakes the excerpt for a question does.
 * Audit events are read from the batches the observability push sends to a
 * local stand-in for the platform, so each comes with the agent it is exported
 * under. The API key the push needs also enables the gateway's other platform
 * calls, which is why that stand-in is the platform's base URL too.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildSessionKey } from '@hybridclaw/shared/session-keys';
import { estimateMessageTokens } from '@hybridclaw/shared/token-estimate';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import type { ChatMessage } from '../container/src/types.js';
import { HEARTBEAT_POLL_PROMPT } from '../src/scheduler/heartbeat-prompt.js';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';
import {
  type ModelRequestBody,
  startScriptedModelServer,
} from './helpers/scripted-model-server.js';
import { cleanupTrackedTempDirs } from './test-utils.js';

const MODEL = 'vllm/scripted';
const SUMMARY = 'Scripted summary: the user prefers primary sources.';
const USER_TURN = 'Good morning, what is on today?';
const OUTAGE = 'scripted provider outage';
const TURN_TIMEOUT_MS = 60_000;
// Not the default agent, so its events are not exported under it by default.
const OTHER_AGENT = 'research';
// An agent whose workspace is still empty when its first turn arrives.
const NEW_AGENT = 'archive';

const flushModels = [
  ['appends the facts', true, { outcome: 'verified' }],
  [
    'answers the excerpt without a tool call',
    false,
    { outcome: 'failed', reason: 'no_tool_call' },
  ],
] as const;

function messageText(message: ChatMessage | undefined): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => ('text' in part && part.text ? part.text : ''))
    .join('\n');
}

const MAINTENANCE_EVENTS = [
  'session.compaction',
  'memory.flush',
  'session.reset',
];

type PushedBatch = {
  agent_id: string;
  events: Array<{
    session_id: string;
    event_type: string;
    run_id: string;
    payload: Record<string, unknown>;
  }>;
};

/**
 * Stands in for the platform, so that no request of the gateway or its
 * workers leaves the machine. It keeps the event batches it is sent and
 * answers everything else with an empty object.
 */
async function startPlatformServer() {
  const batches: PushedBatch[] = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url?.endsWith('/ingest-token:ensure')) {
      res.end(JSON.stringify({ success: true, token: 'ingest-token' }));
      return;
    }
    if (!req.url?.endsWith('/events:batch')) {
      res.end('{}');
      return;
    }
    const batch = JSON.parse(text) as PushedBatch;
    batches.push(batch);
    res.end(
      JSON.stringify({ status: 'ok', inserted_events: batch.events.length }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { server, port, batches };
}

const script = { appends: true, fact: '', flushTurns: 0, outage: false };
const tempDirs: string[] = [];
let gateway: Awaited<ReturnType<typeof startGateway>>;

async function startGateway() {
  const model = await startScriptedModelServer(
    (body: ModelRequestBody) => {
      // The scripted server answers a reply that throws with a 502.
      if (script.outage) throw new Error(OUTAGE);
      // Only an agent run offers tools: a turn or a memory flush.
      if (!body.tools?.length) return { role: 'assistant', content: SUMMARY };
      const last = body.messages.at(-1);
      if (last?.role === 'tool')
        return { role: 'assistant', content: 'Saved.' };
      if (
        [USER_TURN, HEARTBEAT_POLL_PROMPT].some((turn) =>
          messageText(last).includes(turn),
        )
      ) {
        return { role: 'assistant', content: 'Nothing is planned.' };
      }
      script.flushTurns += 1;
      if (!script.appends) {
        return {
          role: 'assistant',
          content: 'Primary sources are a good choice.',
        };
      }
      const notePath = /memory\/\d{4}-\d{2}-\d{2}\.md/.exec(messageText(last));
      if (!notePath) throw new Error('The flush turn named no daily note');
      return {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: `flush_${script.flushTurns}`,
            type: 'function',
            function: {
              name: 'memory',
              arguments: JSON.stringify({
                action: 'append',
                file_path: notePath[0],
                content: script.fact,
              }),
            },
          },
        ],
      };
    },
    { model: 'scripted' },
  );
  const platform = await startPlatformServer();
  const platformUrl = `http://127.0.0.1:${platform.port}`;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-session-maint-'));
  tempDirs.push(root);
  fs.writeFileSync(
    path.join(root, 'config.json'),
    JSON.stringify({
      local: {
        backends: {
          vllm: {
            enabled: true,
            baseUrl: `http://127.0.0.1:${model.port}/v1`,
          },
        },
      },
      agents: { defaults: { model: MODEL } },
      container: { sandboxMode: 'host' },
      // The API key below turns on every platform call, not only the push.
      hybridai: { baseUrl: platformUrl },
      observability: { enabled: true, baseUrl: platformUrl },
      sessionCompaction: {
        enabled: true,
        threshold: 20,
        keepRecent: 4,
        preCompactionMemoryFlush: { enabled: true },
      },
      sessionReset: {
        defaultPolicy: { mode: 'idle', atHour: 4, idleMinutes: 1 },
      },
    }),
  );
  vi.stubEnv('HYBRIDCLAW_DATA_DIR', root);
  vi.stubEnv('HYBRIDCLAW_ACCEPT_TRUST', 'true');
  vi.stubEnv('HYBRIDAI_API_KEY', 'test-key');
  vi.resetModules();

  const dbPath = path.join(root, 'test.db');
  const { initDatabase } = await import('../src/memory/db.js');
  initDatabase({ quiet: true, dbPath });
  const config = await import('../src/config/config.js');
  const { memoryService } = await import('../src/memory/memory-service.js');
  const { agentWorkspaceDir, ensureAgentDirs } = await import(
    '../src/infra/ipc.js'
  );
  const { stopAllExecutions } = await import('../src/agent/executor.js');
  const { maybeCompactSession } = await import(
    '../src/session/session-maintenance.js'
  );
  const { handleGatewayMessage } = await import(
    '../src/gateway/gateway-chat-service.js'
  );
  const { currentDateStampInTimezone, readUserTimezoneFile } = await import(
    '@hybridclaw/shared/workspace-time'
  );
  const { flushAuditTrail } = await import('../src/audit/audit-trail.js');
  const { startObservabilityIngest, stopObservabilityIngest } = await import(
    '../src/audit/observability-ingest.js'
  );
  const { getStructuredAuditAfterId } = await import('../src/memory/db.js');
  const { upsertRegisteredAgent } = await import(
    '../src/agents/agent-registry.js'
  );
  const { startHeartbeat, stopHeartbeat } = await import(
    '../src/scheduler/heartbeat.js'
  );
  upsertRegisteredAgent({ id: OTHER_AGENT, displayName: 'Research' });
  upsertRegisteredAgent({ id: NEW_AGENT, displayName: 'Archive' });
  ensureAgentDirs('main');
  ensureAgentDirs(OTHER_AGENT);
  const workspace = agentWorkspaceDir('main');

  const sql = <Row>(run: (database: Database.Database) => Row): Row => {
    const database = new Database(dbPath);
    try {
      return run(database);
    } finally {
      database.close();
    }
  };

  return {
    memoryService,
    maybeCompactSession,
    handleGatewayMessage,
    archives(sessionId: string) {
      const dir = path.join(config.DATA_DIR, 'compaction-archives', sessionId);
      return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    },
    setSummary(sessionId: string, summary: string) {
      sql((database) =>
        database
          .prepare('UPDATE sessions SET session_summary = ? WHERE id = ?')
          .run(summary, sessionId),
      );
    },
    readNote() {
      const stamp = currentDateStampInTimezone(
        readUserTimezoneFile(path.join(workspace, 'USER.md')),
      );
      try {
        return fs.readFileSync(
          path.join(workspace, `memory/${stamp}.md`),
          'utf8',
        );
      } catch {
        return '';
      }
    },
    seedSession(sessionId: string, messages: number, agentId?: string) {
      memoryService.getOrCreateSession(sessionId, null, 'web', agentId);
      for (let index = 0; index < messages; index += 1) {
        const user = index % 2 === 0;
        memoryService.storeMessage({
          sessionId,
          userId: user ? 'user_a' : 'assistant',
          username: user ? 'user_a' : null,
          role: user ? 'user' : 'assistant',
          content: user
            ? `Turn ${index}: remember that I prefer primary sources.`
            : `Turn ${index}: noted.`,
        });
      }
    },
    /** One tick of the real heartbeat; resolves with what it delivers. */
    heartbeat() {
      fs.writeFileSync(
        path.join(workspace, 'HEARTBEAT.md'),
        '- Report what is planned for today.\n',
      );
      return new Promise<string>((resolve) => {
        startHeartbeat('main', 50, (text) => {
          stopHeartbeat();
          resolve(text);
        });
      });
    },
    /**
     * The events the observability push sent for a session: its maintenance
     * events, or with `all` every event.
     */
    async pushedEvents(sessionId: string, all = false) {
      await flushAuditTrail();
      const recorded = getStructuredAuditAfterId(0, 5_000).length;
      startObservabilityIngest();
      try {
        await vi.waitFor(
          () =>
            expect(
              platform.batches.reduce(
                (sum, batch) => sum + batch.events.length,
                0,
              ),
            ).toBe(recorded),
          { timeout: 10_000 },
        );
      } finally {
        stopObservabilityIngest();
      }
      return platform.batches.flatMap((batch) =>
        batch.events
          .filter(
            (event) =>
              event.session_id === sessionId &&
              (all || MAINTENANCE_EVENTS.includes(event.event_type)),
          )
          .map(({ event_type, run_id, payload }) => ({
            agent_id: batch.agent_id,
            event_type,
            run_id,
            payload,
          })),
      );
    },
    storedMessages: (sessionId: string) =>
      sql(
        (database) =>
          database
            .prepare(
              'SELECT COUNT(*) AS count FROM messages WHERE session_id = ?',
            )
            .get(sessionId) as { count: number },
      ).count,
    expire(sessionId: string) {
      const lastActive = new Date(Date.now() - 2 * 3_600_000)
        .toISOString()
        .slice(0, 19)
        .replace('T', ' ');
      sql((database) =>
        database
          .prepare('UPDATE sessions SET last_active = ? WHERE id = ?')
          .run(lastActive, sessionId),
      );
    },
    async stop() {
      stopHeartbeat();
      stopAllExecutions();
      for (const { server } of [model, platform]) {
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
      }
      await cleanupGatewayRuntime();
    },
  };
}

beforeAll(async () => {
  gateway = await startGateway();
}, TURN_TIMEOUT_MS);

afterAll(async () => {
  try {
    await gateway?.stop();
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    cleanupTrackedTempDirs(tempDirs);
  }
});

function prepareFlushModel(appends: boolean, fact: string, outage = false) {
  script.appends = appends;
  script.fact = fact;
  script.flushTurns = 0;
  script.outage = outage;
}

test.each(flushModels)(
  'an over-threshold session compacts when the flush model %s',
  async (_label, appends, flushed) => {
    const fact = `The user prefers primary sources (compaction, ${appends}).`;
    const sessionId = `compaction-${appends}`;
    prepareFlushModel(appends, fact);
    gateway.seedSession(sessionId, 24);
    const noteBefore = gateway.readNote();

    await gateway.maybeCompactSession({
      sessionId,
      agentId: 'main',
      chatbotId: '',
      enableRag: false,
      model: MODEL,
      channelId: 'web',
    });

    const session = gateway.memoryService.getSessionById(sessionId);
    expect(script.flushTurns).toBe(1);
    expect(session?.compaction_count).toBe(1);
    expect(session?.session_summary).toContain(SUMMARY);
    expect(gateway.storedMessages(sessionId)).toBeLessThan(24);
    // A verified flush is recorded; one that saved nothing changes no note.
    expect(gateway.readNote().split(fact)).toHaveLength(appends ? 2 : 1);
    if (!appends) expect(gateway.readNote()).toBe(noteBefore);
    expect(Boolean(session?.memory_flush_at)).toBe(appends);

    const events = await gateway.pushedEvents(sessionId);
    expect(events).toEqual([
      {
        agent_id: 'main',
        event_type: 'memory.flush',
        run_id: expect.stringMatching(/^compaction_/),
        payload: {
          type: 'memory.flush',
          executingAgentId: 'main',
          ...flushed,
          trigger: 'compaction',
          batches: 1,
          batchesVerified: appends ? 1 : 0,
        },
      },
      {
        agent_id: 'main',
        event_type: 'session.compaction',
        run_id: events[0]?.run_id,
        payload: {
          type: 'session.compaction',
          executingAgentId: 'main',
          outcome: 'completed',
          trigger: 'messages',
          tokensBefore: expect.any(Number),
          tokensAfter: expect.any(Number),
          historyBudgetTokens: expect.any(Number),
          messagesCompacted: 20,
          messagesPreserved: 4,
          stages: expect.any(Number),
        },
      },
    ]);
  },
  TURN_TIMEOUT_MS,
);

test(
  'a provider outage leaves the session as it was, and it compacts once the model answers again',
  async () => {
    const sessionId = 'compaction-outage';
    const previousSummary = 'Earlier summary: the user plans a trip.';
    const target = {
      sessionId,
      agentId: 'main',
      chatbotId: '',
      enableRag: false,
      model: MODEL,
      channelId: 'web',
    };
    gateway.seedSession(sessionId, 24);
    gateway.setSummary(sessionId, previousSummary);

    prepareFlushModel(false, '', true);
    await expect(gateway.maybeCompactSession(target)).rejects.toThrow(OUTAGE);

    const failed = gateway.memoryService.getSessionById(sessionId);
    expect(failed?.session_summary).toBe(previousSummary);
    expect(failed?.compaction_count).toBe(0);
    expect(gateway.storedMessages(sessionId)).toBe(24);
    expect(gateway.archives(sessionId)).toEqual([]);

    prepareFlushModel(false, '');
    await gateway.maybeCompactSession(target);

    const compacted = gateway.memoryService.getSessionById(sessionId);
    expect(compacted?.session_summary).toContain(SUMMARY);
    expect(compacted?.compaction_count).toBe(1);
    expect(gateway.storedMessages(sessionId)).toBeLessThan(24);
    expect(gateway.archives(sessionId)).toHaveLength(1);

    // Each run has its flush and one compaction event; the summary that could
    // not be produced is a failed compaction.
    const events = await gateway.pushedEvents(sessionId);
    const flush = (reason: string) => ({
      agent_id: 'main',
      event_type: 'memory.flush',
      run_id: expect.stringMatching(/^compaction_/),
      payload: expect.objectContaining({ outcome: 'failed', reason }),
    });
    const compaction = (run: number, outcome: Record<string, unknown>) => ({
      agent_id: 'main',
      event_type: 'session.compaction',
      run_id: events[run]?.run_id,
      payload: {
        type: 'session.compaction',
        executingAgentId: 'main',
        trigger: 'messages',
        tokensBefore: expect.any(Number),
        historyBudgetTokens: expect.any(Number),
        ...outcome,
      },
    });
    expect(events).toEqual([
      flush('run_error'),
      compaction(0, { outcome: 'failed', reason: 'compaction_error' }),
      flush('no_tool_call'),
      compaction(2, {
        outcome: 'completed',
        tokensAfter: expect.any(Number),
        messagesCompacted: 20,
        messagesPreserved: 4,
        stages: expect.any(Number),
      }),
    ]);
    expect(events[2]?.run_id).not.toBe(events[0]?.run_id);
  },
  TURN_TIMEOUT_MS,
);

test(
  'an over-threshold session addressed by its key compacts',
  async () => {
    // What the heartbeat passes instead of an instance id.
    const sessionKey = buildSessionKey('main', 'web', 'dm', 'user_a');
    prepareFlushModel(false, '');
    gateway.seedSession(sessionKey, 24);
    const instanceId = gateway.memoryService.getSessionById(sessionKey)?.id;
    expect(instanceId).not.toBe(sessionKey);
    expect(gateway.storedMessages(instanceId ?? '')).toBe(24);

    await gateway.maybeCompactSession({
      sessionId: sessionKey,
      agentId: 'main',
      chatbotId: '',
      enableRag: false,
      model: MODEL,
      channelId: 'web',
    });

    const session = gateway.memoryService.getSessionById(sessionKey);
    expect(session?.id).toBe(instanceId);
    expect(script.flushTurns).toBe(1);
    expect(session?.compaction_count).toBe(1);
    expect(gateway.storedMessages(instanceId ?? '')).toBeLessThan(24);
  },
  TURN_TIMEOUT_MS,
);

test(
  'callers by key and by instance id overlap into one flush and one compaction',
  async () => {
    const sessionKey = buildSessionKey('main', 'web', 'dm', 'user_b');
    prepareFlushModel(false, '');
    gateway.seedSession(sessionKey, 24);
    const instanceId =
      gateway.memoryService.getSessionById(sessionKey)?.id ?? '';
    expect(instanceId).not.toBe(sessionKey);
    const target = {
      agentId: 'main',
      chatbotId: '',
      enableRag: false,
      model: MODEL,
      channelId: 'web',
    };

    // A heartbeat's compaction and a chat turn's, started together.
    await Promise.all([
      gateway.maybeCompactSession({ ...target, sessionId: sessionKey }),
      gateway.maybeCompactSession({ ...target, sessionId: instanceId }),
    ]);

    expect(script.flushTurns).toBe(1);
    expect(
      gateway.memoryService.getSessionById(instanceId)?.compaction_count,
    ).toBe(1);
  },
  TURN_TIMEOUT_MS,
);

test(
  "a heartbeat's compaction is recorded in the same stream as its turns",
  async () => {
    const sessionKey = buildSessionKey(
      'main',
      'heartbeat',
      'system',
      'default',
    );
    prepareFlushModel(false, '');
    gateway.seedSession(sessionKey, 24);
    const instanceId =
      gateway.memoryService.getSessionById(sessionKey)?.id ?? '';
    expect(instanceId).toMatch(/^sess_/);

    // The heartbeat stores its turn and starts the compaction on its own.
    expect(await gateway.heartbeat()).toBe('Nothing is planned.');
    await vi.waitFor(
      () =>
        expect(
          gateway.memoryService.getSessionById(instanceId)?.compaction_count,
        ).toBe(1),
      { timeout: TURN_TIMEOUT_MS },
    );

    // The heartbeat records its turn under the key, so that is where a reader
    // of its stream finds the maintenance too; the instance id has no stream.
    expect(await gateway.pushedEvents(instanceId, true)).toEqual([]);
    const stream = (await gateway.pushedEvents(sessionKey, true)).map(
      (event) => [event.run_id.split('_')[0], event.event_type],
    );
    for (const event of [
      ['heartbeat', 'session.start'],
      ['heartbeat', 'turn.start'],
      ['heartbeat', 'turn.end'],
      ['compaction', 'memory.flush'],
      ['compaction', 'session.compaction'],
    ]) {
      expect(stream).toContainEqual(event);
    }
  },
  TURN_TIMEOUT_MS,
);

test(
  "maintenance of another agent's session is exported under that agent",
  async () => {
    // What a channel sends: the conversation's key, which names the peer.
    const sessionKey = buildSessionKey(OTHER_AGENT, 'web', 'dm', 'user_b');
    prepareFlushModel(false, '');
    gateway.seedSession(sessionKey, 24, OTHER_AGENT);
    const ended = gateway.memoryService.getSessionById(sessionKey)?.id ?? '';
    expect(ended).toMatch(/^sess_/);
    // The estimate the trigger compares with the history budget.
    const historyTokens = () =>
      gateway.memoryService
        .getRecentMessages(ended)
        .reduce(
          (total, { role, content }) =>
            total +
            estimateMessageTokens([
              { role: role as ChatMessage['role'], content },
            ]),
          0,
        );
    const tokensBefore = historyTokens();

    await gateway.maybeCompactSession({
      sessionId: sessionKey,
      agentId: OTHER_AGENT,
      chatbotId: '',
      enableRag: false,
      model: MODEL,
      channelId: 'web',
    });
    const tokensAfter = historyTokens();
    gateway.expire(ended);
    const result = await gateway.handleGatewayMessage({
      sessionId: sessionKey,
      guildId: null,
      channelId: 'web',
      userId: 'user_b',
      username: 'user_b',
      content: USER_TURN,
      agentId: OTHER_AGENT,
      model: MODEL,
      chatbotId: '',
    });
    expect(result.status).toBe('success');
    const continued = gateway.memoryService.getSessionById(sessionKey)?.id;
    expect(continued).not.toBe(ended);

    // The compaction was asked for by key, so it is recorded on the key. The
    // chat turn runs on the instance: its flush and the reset are on the one
    // that ended.
    const compaction = await gateway.pushedEvents(sessionKey);
    const reset = await gateway.pushedEvents(ended);
    expect(
      [compaction, reset].map((events) =>
        events.map((event) => [event.agent_id, event.event_type]),
      ),
    ).toEqual([
      [
        [OTHER_AGENT, 'memory.flush'],
        [OTHER_AGENT, 'session.compaction'],
      ],
      [
        [OTHER_AGENT, 'memory.flush'],
        [OTHER_AGENT, 'session.reset'],
      ],
    ]);
    expect(compaction[1]?.payload).toMatchObject({ tokensBefore, tokensAfter });
    expect(tokensAfter).toBeLessThan(tokensBefore);
    expect(reset[1]?.payload).toEqual({
      type: 'session.reset',
      executingAgentId: OTHER_AGENT,
      reason: 'idle',
      newSessionId: continued,
      resetCount: 1,
    });
    // No payload names the peer; only the envelope of a run by key does.
    expect(JSON.stringify([compaction, reset])).not.toContain('user_b');
  },
  TURN_TIMEOUT_MS,
);

test(
  'the rotation after a workspace reset records no session.reset',
  async () => {
    const sessionId = 'workspace-reset';
    gateway.seedSession(sessionId, 4, NEW_AGENT);

    const result = await gateway.handleGatewayMessage({
      sessionId,
      guildId: null,
      channelId: 'web',
      userId: 'user_a',
      username: 'user_a',
      content: USER_TURN,
      agentId: NEW_AGENT,
      model: MODEL,
      chatbotId: '',
    });

    // The agent's workspace was empty, so the turn ran in a new instance.
    expect(result.status).toBe('success');
    expect(result.sessionId).not.toBe(sessionId);
    expect(
      gateway.memoryService.getSessionById(result.sessionId ?? '')?.reset_count,
    ).toBe(1);
    expect(await gateway.pushedEvents(sessionId)).toEqual([]);
    expect(await gateway.pushedEvents(result.sessionId ?? '')).toEqual([]);
  },
  TURN_TIMEOUT_MS,
);

test.each(flushModels)(
  'an expired session resets when the flush model %s',
  async (_label, appends, flushed) => {
    const fact = `The user prefers primary sources (reset, ${appends}).`;
    const sessionId = `reset-${appends}`;
    prepareFlushModel(appends, fact);
    gateway.seedSession(sessionId, 4);
    gateway.expire(sessionId);
    const noteBefore = gateway.readNote();

    const result = await gateway.handleGatewayMessage({
      sessionId,
      guildId: null,
      channelId: 'web',
      userId: 'user_a',
      username: 'user_a',
      content: USER_TURN,
      agentId: 'main',
      model: MODEL,
      chatbotId: '',
    });

    expect(script.flushTurns).toBe(1);
    expect(result).toMatchObject({
      status: 'success',
      result: 'Nothing is planned.',
    });
    expect(result.sessionId).not.toBe(sessionId);
    const current = gateway.memoryService.getSessionById(
      result.sessionId ?? sessionId,
    );
    // The turn ran in a new instance, which holds only this exchange.
    expect(current?.reset_count).toBe(1);
    expect(current?.message_count).toBe(2);
    // The reset starts a new instance; the previous one keeps its messages.
    expect(gateway.storedMessages(sessionId)).toBe(4);
    expect(gateway.readNote().split(fact)).toHaveLength(appends ? 2 : 1);
    if (!appends) expect(gateway.readNote()).toBe(noteBefore);

    // The session that ended carries both events; the reset names its successor.
    expect(await gateway.pushedEvents(sessionId)).toEqual([
      {
        agent_id: 'main',
        event_type: 'memory.flush',
        run_id: expect.stringMatching(/^memory-flush_/),
        payload: {
          type: 'memory.flush',
          executingAgentId: 'main',
          ...flushed,
          trigger: 'session_reset',
          batches: 1,
          batchesVerified: appends ? 1 : 0,
        },
      },
      {
        agent_id: 'main',
        event_type: 'session.reset',
        run_id: expect.stringMatching(/^session-reset_/),
        payload: {
          type: 'session.reset',
          executingAgentId: 'main',
          reason: 'idle',
          newSessionId: result.sessionId,
          resetCount: 1,
        },
      },
    ]);
  },
  TURN_TIMEOUT_MS,
);
