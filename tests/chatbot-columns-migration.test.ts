import Database from 'better-sqlite3';
import { afterEach, expect, test } from 'vitest';
import {
  columnExists,
  DATABASE_SCHEMA_VERSION,
  runMigrations,
} from '../src/memory/schema/migrations.ts';

const RETIRED_COLUMNS = [
  ['sessions', 'chatbot_id'],
  ['sessions', 'enable_rag'],
  ['agents', 'chatbot_id'],
  ['agents', 'enable_rag'],
  ['agents', 'proxy'],
  ['request_log', 'chatbot_id'],
] as const;

const openDatabases: Database.Database[] = [];

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
});

function openMigratedDatabase(): Database.Database {
  const database = new Database(':memory:');
  openDatabases.push(database);
  runMigrations(database, { quiet: true });
  return database;
}

test('a new database has no chatbot, RAG or proxy columns', () => {
  const database = openMigratedDatabase();

  for (const [table, column] of RETIRED_COLUMNS) {
    expect(columnExists(database, table, column), `${table}.${column}`).toBe(
      false,
    );
  }
});

test.each([85, 86])(
  'upgrading from v%i drops the retired columns and keeps the rows',
  (fromVersion) => {
    const database = openMigratedDatabase();
    for (const [table, column] of RETIRED_COLUMNS) {
      database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
    database
      .prepare(
        `INSERT INTO sessions (id, session_key, main_session_key, channel_id, agent_id, chatbot_id, enable_rag)
         VALUES ('session_a', 'session_a', 'session_a', 'web', 'main', 'bot_a', '1')`,
      )
      .run();
    database
      .prepare(
        `INSERT INTO agents (id, chatbot_id, enable_rag, proxy)
         VALUES ('agent_a', 'bot_a', '1', '{"kind":"hybridai"}')`,
      )
      .run();
    database.pragma(`user_version = ${fromVersion}`);

    runMigrations(database, { quiet: true });

    for (const [table, column] of RETIRED_COLUMNS) {
      expect(columnExists(database, table, column), `${table}.${column}`).toBe(
        false,
      );
    }
    expect(database.pragma('user_version', { simple: true })).toBe(
      DATABASE_SCHEMA_VERSION,
    );
    expect(
      database.prepare("SELECT id FROM sessions WHERE id = 'session_a'").get(),
    ).toEqual({ id: 'session_a' });
    expect(
      database.prepare("SELECT id FROM agents WHERE id = 'agent_a'").get(),
    ).toEqual({ id: 'agent_a' });
  },
);
