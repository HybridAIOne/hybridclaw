/**
 * Decides which chats a cleanup may delete: those without a message from the
 * user, a delivered task result or a scheduled task, which would be deleted
 * with its chat. The greeting an agent opens a chat with does not count.
 *
 * NOT `sessionHasUserMessages`, which tells `/new` whether a chat was used.
 */
import type Database from 'better-sqlite3';
import { withMemoryDatabase } from './database.js';
import { tableExists } from './schema/migrations.js';
import { resolveSessionIdCompat } from './sessions.js';

function contentSql(db: Database.Database, sessionId: string): string {
  // The doctor reads a database before its migration; until schema v34 `tasks`
  // held the tasks.
  const tasks = tableExists(db, 'jobs')
    ? "jobs WHERE kind = 'scheduled_task' AND"
    : 'tasks WHERE';
  // `assistant` wrote the greeting; a task result comes from `scheduler`.
  return `(
    EXISTS (SELECT 1 FROM messages WHERE session_id = ${sessionId}
      AND (role = 'user' OR user_id <> 'assistant'))
    OR EXISTS (SELECT 1 FROM ${tasks} session_id = ${sessionId}))`;
}

export function listSessionsWithoutContent(
  db: Database.Database,
): Array<{ id: string; last_active: string }> {
  return db
    .prepare<[], { id: string; last_active: string }>(
      `SELECT id, last_active FROM sessions s WHERE NOT ${contentSql(db, 's.id')}`,
    )
    .all();
}

export function sessionHasContent(sessionId: string): boolean {
  const id = resolveSessionIdCompat(sessionId);
  return withMemoryDatabase(
    (db) =>
      db
        .prepare(`SELECT ${contentSql(db, '@id')}`)
        .pluck()
        .get({ id }) === 1,
  );
}
