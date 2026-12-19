/**
 * Session maintenance with nothing mocked but the model: the gateway's own
 * modules on a throwaway data dir and SQLite database, the agent worker
 * spawned by the real host runner, and the real memory tool writing the daily
 * note. The scripted model answers a flush turn either with a `memory` append
 * or with prose, as a model that mistakes the excerpt for a question does.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { buildSessionKey } from '@hybridclaw/shared/session-keys';
import type { ChatMessage } from '../container/src/types.js';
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

const flushModels = [
  ['appends the facts', true],
  ['answers the excerpt without a tool call', false],
] as const;

function messageText(message: ChatMessage | undefined): string {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => ('text' in part && part.text ? part.text : ''))
    .join('\n');
}

const script = { appends: true, fact: '', flushTurns: 0, outage: false };
const tempDirs: string[] = [];
let gateway: Awaited<ReturnType<typeof startGateway>>;

async function startGateway() {
  const model = await startScriptedModelServer(
    (body: ModelRequestBody) => {
      // The scripted server answers a reply that throws with a 502.
      if (script.outage) throw new Error(OUTAGE);
      // Only an agent run offers tools: the user's turn or a memory flush.
      if (!body.tools?.length) return { role: 'assistant', content: SUMMARY };
      const last = body.messages.at(-1);
      if (last?.role === 'tool') return { role: 'assistant', content: 'Saved.' };
      if (messageText(last).includes(USER_TURN)) {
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
  ensureAgentDirs('main');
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
    seedSession(sessionId: string, messages: number) {
      memoryService.getOrCreateSession(sessionId, null, 'web');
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
      stopAllExecutions();
      await new Promise<void>((resolve) => {
        model.server.close(() => resolve());
        model.server.closeAllConnections();
      });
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
  async (_label, appends) => {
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
    await expect(gateway.maybeCompactSession(target)).rejects.toThrow(
      OUTAGE,
    );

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

test.each(flushModels)(
  'an expired session resets when the flush model %s',
  async (_label, appends) => {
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
  },
  TURN_TIMEOUT_MS,
);
