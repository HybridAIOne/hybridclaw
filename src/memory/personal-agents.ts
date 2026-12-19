/**
 * Which agents were made for one person. `extends` alone does not say so: any
 * agent may inherit from a parent, and a channel user may be routed to it.
 */
import type Database from 'better-sqlite3';
import { withMemoryDatabase } from './database.js';

export function createPersonalAgentsSchema(database: Database.Database): void {
  database.exec(`CREATE TABLE IF NOT EXISTS personal_agents (
    agent_id TEXT PRIMARY KEY
  )`);
}

/**
 * Marks the personal agents made before this table: children someone is
 * assigned to, named `<parent>-<person>` as `createPersonalAgent` names them.
 */
export function backfillPersonalAgents(database: Database.Database): void {
  database.exec(`INSERT OR IGNORE INTO personal_agents (agent_id)
    SELECT a.id FROM agents a
    WHERE a.extends_agent_id IS NOT NULL AND a.extends_agent_id <> ''
      AND substr(a.id, 1, length(a.extends_agent_id) + 1) = a.extends_agent_id || '-'
      AND a.id IN (SELECT agent_id FROM channel_users WHERE agent_id IS NOT NULL)`);
}

export function markPersonalAgent(agentId: string): void {
  withMemoryDatabase((db) =>
    db
      .prepare('INSERT OR IGNORE INTO personal_agents (agent_id) VALUES (?)')
      .run(agentId),
  );
}

export function listMarkedPersonalAgentIds(): Set<string> {
  const rows = withMemoryDatabase(
    (db) =>
      db.prepare('SELECT agent_id FROM personal_agents').all() as {
        agent_id: string;
      }[],
  );
  return new Set(rows.map((row) => row.agent_id));
}
