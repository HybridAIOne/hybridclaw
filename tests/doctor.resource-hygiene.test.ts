import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, expect, test, vi } from 'vitest';
import { sessionDirectoryName } from '../src/utils/session-directory.js';
import { cleanupGatewayRuntime } from './helpers/gateway-test-setup.js';

const ORIGINAL_HOME = process.env.HOME;
const tempDirs: string[] = [];
const tempPaths: string[] = [];

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-hygiene-'));
  tempDirs.push(dir);
  return dir;
}

function rememberPath(targetPath: string): string {
  tempPaths.push(targetPath);
  return targetPath;
}

function restoreEnvVar(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
    return;
  }
  process.env[name] = value;
}

function setOldMtime(targetPath: string, ageMs: number): void {
  const date = new Date(Date.now() - ageMs);
  fs.utimesSync(targetPath, date, date);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetModules();
  restoreEnvVar('HOME', ORIGINAL_HOME);
  while (tempPaths.length > 0) {
    const targetPath = tempPaths.pop();
    if (!targetPath) continue;
    fs.rmSync(targetPath, { recursive: true, force: true });
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('old temp media check prunes only managed temp directories older than 24h', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const oldDir = rememberPath(
    fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-wa-')),
  );
  const recentDir = rememberPath(
    fs.mkdtempSync(path.join(os.tmpdir(), 'hybridclaw-slack-')),
  );
  fs.writeFileSync(path.join(oldDir, 'stale.txt'), 'stale');
  fs.writeFileSync(path.join(recentDir, 'recent.txt'), 'recent');
  setOldMtime(path.join(oldDir, 'stale.txt'), 2 * 24 * 60 * 60 * 1000);
  setOldMtime(oldDir, 2 * 24 * 60 * 60 * 1000);

  const { checkOldTempMedia } = await import(
    '../src/doctor/checks/resource-hygiene.ts'
  );

  const [result] = await checkOldTempMedia();

  expect(result).toMatchObject({
    label: 'Old temp media',
    severity: 'warn',
  });
  await result.fix?.apply();

  expect(fs.existsSync(oldDir)).toBe(false);
  expect(fs.existsSync(recentDir)).toBe(true);
});

test('stale workspace check separates safe orphaned workspaces from git-backed ones', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase } = await import('../src/memory/db.ts');
  const { DATA_DIR } = await import('../src/config/config.ts');
  initDatabase({ quiet: true });

  const safeWorkspaceRoot = rememberPath(
    path.join(DATA_DIR, 'agents', 'orphan-safe'),
  );
  const riskyWorkspaceRoot = rememberPath(
    path.join(DATA_DIR, 'agents', 'orphan-git'),
  );
  fs.mkdirSync(path.join(safeWorkspaceRoot, 'workspace'), { recursive: true });
  fs.writeFileSync(path.join(safeWorkspaceRoot, 'workspace', 'note.txt'), 'x');
  fs.mkdirSync(path.join(riskyWorkspaceRoot, 'workspace', '.git'), {
    recursive: true,
  });
  setOldMtime(
    path.join(safeWorkspaceRoot, 'workspace', 'note.txt'),
    8 * 24 * 60 * 60 * 1000,
  );
  setOldMtime(
    path.join(riskyWorkspaceRoot, 'workspace', '.git'),
    8 * 24 * 60 * 60 * 1000,
  );
  setOldMtime(safeWorkspaceRoot, 8 * 24 * 60 * 60 * 1000);
  setOldMtime(riskyWorkspaceRoot, 8 * 24 * 60 * 60 * 1000);

  const { checkStaleWorkspaces } = await import(
    '../src/doctor/checks/resource-hygiene.ts'
  );

  const results = await checkStaleWorkspaces();
  const safeResult = results.find(
    (result) => result.label === 'Stale workspaces',
  );
  const riskyResult = results.find(
    (result) => result.label === 'Git-backed stale workspaces',
  );

  expect(safeResult).toMatchObject({
    severity: 'warn',
  });
  expect(riskyResult).toMatchObject({
    severity: 'error',
    fix: expect.objectContaining({
      requiresApproval: true,
    }),
  });

  await safeResult?.fix?.apply();

  expect(fs.existsSync(safeWorkspaceRoot)).toBe(false);
  expect(fs.existsSync(riskyWorkspaceRoot)).toBe(true);
});

async function seedCompactionBacklog(
  maybeCompactSession: (params: { sessionId: string }) => Promise<void>,
) {
  vi.doMock('../src/session/session-maintenance.js', () => ({
    maybeCompactSession,
  }));

  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { DB_PATH } = await import('../src/config/config.ts');

  initDatabase({ quiet: true });
  const newerLargerSession = getOrCreateSession(
    'session-backlog-newer',
    null,
    'web',
    'main',
  );
  const olderSmallerSession = getOrCreateSession(
    'session-backlog-older',
    null,
    'web',
    'main',
  );
  const db = new Database(DB_PATH);
  db.prepare(
    'UPDATE sessions SET message_count = ?, last_active = ? WHERE id = ?',
  ).run(250, '2026-04-10T00:00:00.000Z', newerLargerSession.id);
  db.prepare(
    'UPDATE sessions SET message_count = ?, last_active = ? WHERE id = ?',
  ).run(220, '2026-04-01T00:00:00.000Z', olderSmallerSession.id);
  db.close();

  const { checkSessionCompactionBacklog } = await import(
    '../src/doctor/checks/resource-hygiene.ts'
  );

  const [result] = await checkSessionCompactionBacklog();
  return { newerLargerSession, olderSmallerSession, result };
}

test('session compaction backlog fix compacts oversized idle sessions and reports the oldest idle activity', async () => {
  const maybeCompactSessionMock = vi.fn(async () => {});
  const { newerLargerSession, olderSmallerSession, result } =
    await seedCompactionBacklog(maybeCompactSessionMock);

  expect(result).toMatchObject({
    label: 'Session compaction backlog',
    severity: 'warn',
  });
  expect(result.message).toContain('largest 250 messages');
  expect(result.message).toContain('oldest activity 2026-04-01T00:00:00.000Z');

  await result.fix?.apply();

  expect(maybeCompactSessionMock).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: newerLargerSession.id,
      channelId: 'web',
    }),
  );
  expect(maybeCompactSessionMock).toHaveBeenCalledWith(
    expect.objectContaining({
      sessionId: olderSmallerSession.id,
      channelId: 'web',
    }),
  );
});

test('session compaction backlog fix compacts the sessions after one whose compaction fails, then reports the failure', async () => {
  const compacted: string[] = [];
  const { newerLargerSession, olderSmallerSession, result } =
    await seedCompactionBacklog(async ({ sessionId }) => {
      compacted.push(sessionId);
      // The largest session is compacted first.
      if (compacted.length === 1) throw new Error('Provider API error 502');
    });

  await expect(result.fix?.apply()).rejects.toThrow(
    'Compaction failed for 1 of 2 sessions (first error: Provider API error 502)',
  );

  expect(compacted).toEqual([newerLargerSession.id, olderSmallerSession.id]);
});

test('unstarted session check prunes stale sessions with no user messages', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { DB_PATH } = await import('../src/config/config.ts');

  initDatabase({ quiet: true });
  const assistantOnlySession = getOrCreateSession(
    'session-assistant-only-stale',
    null,
    'web',
    'main',
  );
  const userSession = getOrCreateSession(
    'session-with-user-stale',
    null,
    'web',
    'main',
  );
  const recentAssistantOnlySession = getOrCreateSession(
    'session-assistant-only-recent',
    null,
    'web',
    'main',
  );

  const db = new Database(DB_PATH);
  db.prepare(
    'INSERT INTO messages (session_id, user_id, username, role, content, agent_id) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    assistantOnlySession.id,
    'assistant',
    null,
    'assistant',
    'Opening message',
    'main',
  );
  db.prepare(
    'INSERT INTO messages (session_id, user_id, username, role, content, agent_id) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    userSession.id,
    'assistant',
    null,
    'assistant',
    'Opening message',
    'main',
  );
  db.prepare(
    'INSERT INTO messages (session_id, user_id, username, role, content, agent_id) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(userSession.id, 'web', 'Web', 'user', 'Hello', 'main');
  db.prepare(
    'INSERT INTO messages (session_id, user_id, username, role, content, agent_id) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    recentAssistantOnlySession.id,
    'assistant',
    null,
    'assistant',
    'Recent opening',
    'main',
  );
  db.prepare(
    'UPDATE sessions SET message_count = ?, last_active = ? WHERE id = ?',
  ).run(1, '2026-04-01T00:00:00.000Z', assistantOnlySession.id);
  db.prepare(
    'UPDATE sessions SET message_count = ?, last_active = ? WHERE id = ?',
  ).run(2, '2026-04-01T00:00:00.000Z', userSession.id);
  db.prepare(
    'UPDATE sessions SET message_count = ?, last_active = ? WHERE id = ?',
  ).run(1, new Date().toISOString(), recentAssistantOnlySession.id);
  db.close();

  const { checkEmptySessions } = await import(
    '../src/doctor/checks/resource-hygiene.ts'
  );

  const [result] = await checkEmptySessions();

  expect(result).toMatchObject({
    label: 'Unstarted sessions',
    severity: 'warn',
  });
  expect(result.message).toContain('no user messages');

  await result.fix?.apply();

  const verifyDb = new Database(DB_PATH);
  const assistantOnlyRow = verifyDb
    .prepare('SELECT id FROM sessions WHERE id = ?')
    .get(assistantOnlySession.id);
  const userRow = verifyDb
    .prepare('SELECT id FROM sessions WHERE id = ?')
    .get(userSession.id);
  const recentAssistantOnlyRow = verifyDb
    .prepare('SELECT id FROM sessions WHERE id = ?')
    .get(recentAssistantOnlySession.id);
  verifyDb.close();

  expect(assistantOnlyRow).toBeUndefined();
  expect(userRow).toEqual({ id: userSession.id });
  expect(recentAssistantOnlyRow).toEqual({
    id: recentAssistantOnlySession.id,
  });
});

test('unstarted session check keeps a chat with a task, its result or a new message', async () => {
  process.env.HOME = makeTempHome();
  vi.resetModules();
  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { DB_PATH } = await import('../src/config/config.ts');
  initDatabase({ quiet: true });
  const ids = [
    'session-with-task',
    'session-with-result',
    'session-started-later',
    'session-empty',
  ].map((id) => getOrCreateSession(id, null, 'web', 'main').id);
  const db = new Database(DB_PATH);
  db.prepare(
    "INSERT INTO jobs (id, kind, session_id, schedule, action, delivery) VALUES ('job-1', 'scheduled_task', ?, '{}', '{}', '{}')",
  ).run(ids[0]);
  const addMessage = db.prepare(
    "INSERT INTO messages (session_id, user_id, role, content, agent_id) VALUES (?, ?, ?, 'Weekly report', 'main')",
  );
  addMessage.run(ids[1], 'scheduler', 'assistant');
  db.prepare(
    "UPDATE sessions SET last_active = '2026-04-01T00:00:00.000Z'",
  ).run();

  const { checkEmptySessions } = await import(
    '../src/doctor/checks/resource-hygiene.ts'
  );
  const [result] = await checkEmptySessions();
  addMessage.run(ids[2], 'user_a', 'user');
  await result.fix?.apply();

  expect(
    db.prepare('SELECT id FROM sessions ORDER BY id').pluck().all(),
  ).toEqual([
    'session-started-later',
    'session-with-result',
    'session-with-task',
  ]);
  expect(
    db
      .prepare("SELECT id FROM jobs WHERE kind = 'scheduled_task'")
      .pluck()
      .all(),
  ).toEqual(['job-1']);
  db.close();
});

test('unstarted session check reads a database from before the jobs table', async () => {
  process.env.HOME = makeTempHome();
  vi.resetModules();
  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { DB_PATH } = await import('../src/config/config.ts');
  initDatabase({ quiet: true });
  getOrCreateSession('session-with-task', null, 'web', 'main');
  getOrCreateSession('session-empty', null, 'web', 'main');
  const db = new Database(DB_PATH);
  db.exec(`
    DROP TABLE jobs;
    CREATE TABLE tasks (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL);
    INSERT INTO tasks (session_id) VALUES ('session-with-task');
    UPDATE sessions SET last_active = '2026-04-01T00:00:00.000Z';
  `);
  db.close();

  const { checkEmptySessions } = await import(
    '../src/doctor/checks/resource-hygiene.ts'
  );
  const [result] = await checkEmptySessions();

  expect(result.severity).toBe('warn');
  expect(result.message).toMatch(/^1 /);
});

test('hygiene keeps old chats whose agent, session or channel id contains "eval"', async () => {
  const homeDir = makeTempHome();
  process.env.HOME = homeDir;
  vi.resetModules();

  const { initDatabase, getOrCreateSession } = await import(
    '../src/memory/db.ts'
  );
  const { DATA_DIR, DB_PATH } = await import('../src/config/config.ts');

  initDatabase({ quiet: true });
  const sessions = [
    getOrCreateSession('session-agent', null, 'web', 'eval-assistant'),
    getOrCreateSession('retrieval-notes', null, 'web', 'main'),
    getOrCreateSession('session-mail', null, 'medieval@example.com', 'main'),
  ];
  const db = new Database(DB_PATH);
  const auditDirs = sessions.map((session) => {
    db.prepare(
      'INSERT INTO messages (session_id, user_id, username, role, content, agent_id) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(session.id, 'user_a', 'User', 'user', 'Hello', session.agent_id);
    db.prepare(
      'UPDATE sessions SET message_count = 1, last_active = ? WHERE id = ?',
    ).run('2026-04-01T00:00:00.000Z', session.id);
    const dir = path.join(DATA_DIR, 'audit', sessionDirectoryName(session.id));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'wire.jsonl'), '{}');
    setOldMtime(dir, 3 * 24 * 60 * 60 * 1000);
    return dir;
  });
  db.close();

  const { runResourceHygieneMaintenance } = await import(
    '../src/doctor/resource-hygiene.ts'
  );
  await runResourceHygieneMaintenance();
  await cleanupGatewayRuntime();

  const verifyDb = new Database(DB_PATH);
  const kept = verifyDb
    .prepare('SELECT session_id FROM messages ORDER BY id')
    .pluck()
    .all();
  verifyDb.close();
  expect(kept).toEqual(sessions.map((session) => session.id));
  expect(auditDirs.filter((dir) => fs.existsSync(dir))).toEqual(auditDirs);
});
