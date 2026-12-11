/**
 * A hosted grant is claimable once, even across concurrent gateway requests or
 * restarts. Session activity and logout use the separate hosted-session store.
 */

import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { withMemoryDatabase } from './database.js';

export function createHostedLaunchGrantSchema(
  database: Database.Database,
): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS spent_hosted_launch_grants (
      id TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_spent_hosted_launch_grants_expires_at
      ON spent_hosted_launch_grants(expires_at);
  `);
}

export function claimHostedLaunchGrant(
  grantId: string,
  expiresAt: number,
  now: number,
): boolean {
  if (expiresAt <= now) return false;
  const id = createHash('sha256').update(grantId).digest('hex');
  return withMemoryDatabase((db) => {
    db.prepare(
      'DELETE FROM spent_hosted_launch_grants WHERE expires_at <= ?',
    ).run(now);
    return (
      db
        .prepare(
          'INSERT OR IGNORE INTO spent_hosted_launch_grants (id, expires_at) VALUES (?, ?)',
        )
        .run(id, expiresAt).changes === 1
    );
  });
}
