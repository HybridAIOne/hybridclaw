/**
 * Hosted browser-session activity and revocations survive gateway restarts.
 * Signed cookies establish caller claims in auth-token; this store governs lifetime.
 */
import type Database from 'better-sqlite3';
import { withMemoryDatabase } from './database.js';

// A half-hour idle window limits unattended access to the privileged console.
export const HOSTED_WEB_SESSION_IDLE_SECONDS = 30 * 60;

export function createHostedWebSessionSchema(
  database: Database.Database,
): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS hosted_web_sessions (
      id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL,
      last_active_at INTEGER NOT NULL,
      revoked_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_hosted_web_sessions_expires_at
      ON hosted_web_sessions(expires_at);
  `);
}

export function touchHostedWebSession(params: {
  id: string;
  issuedAt: number;
  expiresAt: number;
  now: number;
}): boolean {
  const { id, issuedAt, expiresAt, now } = params;
  if (expiresAt <= now || issuedAt > now) return false;
  const idleCutoff = now - HOSTED_WEB_SESSION_IDLE_SECONDS;
  if (issuedAt > idleCutoff) {
    return withMemoryDatabase((db) => {
      const result = db
        .prepare(`
        INSERT INTO hosted_web_sessions (id, expires_at, last_active_at)
        VALUES (?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET last_active_at = excluded.last_active_at
        WHERE revoked_at IS NULL AND expires_at > ? AND last_active_at > ?
        RETURNING id
      `)
        .get(id, expiresAt, now, now, idleCutoff);
      return Boolean(result);
    });
  }
  return withMemoryDatabase((db) => {
    return (
      db
        .prepare(`
      UPDATE hosted_web_sessions SET last_active_at = ?
      WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND last_active_at > ?
    `)
        .run(now, id, now, idleCutoff).changes > 0
    );
  });
}

export function revokeHostedWebSession(
  id: string,
  expiresAt: number,
  now: number,
): void {
  withMemoryDatabase((db) => {
    db.prepare(`
      INSERT INTO hosted_web_sessions (id, expires_at, last_active_at, revoked_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET revoked_at = COALESCE(revoked_at, excluded.revoked_at)
    `).run(id, expiresAt, now, now);
    db.prepare('DELETE FROM hosted_web_sessions WHERE expires_at <= ?').run(
      now,
    );
  });
}

export function isHostedWebSessionActive(id: string, now: number): boolean {
  return withMemoryDatabase((db) =>
    Boolean(
      db
        .prepare(`
    SELECT id FROM hosted_web_sessions
    WHERE id = ? AND revoked_at IS NULL AND expires_at > ? AND last_active_at > ?
  `)
        .get(id, now, now - HOSTED_WEB_SESSION_IDLE_SECONDS),
    ),
  );
}

export function pruneHostedWebSessions(now: number): void {
  withMemoryDatabase((db) => {
    db.prepare('DELETE FROM hosted_web_sessions WHERE expires_at <= ?').run(
      now,
    );
  });
}
