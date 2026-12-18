import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { errorMessage } from '@hybridclaw/shared/errors';
import { isManagedTempMediaDirName } from '@hybridclaw/shared/managed-temp-media';
import Database from 'better-sqlite3';
import {
  listAgents,
  resolveAgentForRequest,
  resolveAgentWorkspaceId,
} from '../../agents/agent-registry.js';
import {
  DATA_DIR,
  DB_PATH,
  SESSION_COMPACTION_ENABLED,
  SESSION_COMPACTION_THRESHOLD,
} from '../../config/config.js';
import { deleteSessionData } from '../../memory/db.js';
import { maybeCompactSession } from '../../session/session-maintenance.js';
import { sessionDirectoryName } from '../../utils/session-directory.js';
import { formatDuration } from '../../utils/text-format.js';
import type { DiagFix, DiagResult, DoctorCheck } from '../types.js';
import {
  formatBytes,
  makeResult,
  pluralize,
  readDirSize,
  readDiskFreeBytes,
  shortenHomePath,
} from '../utils.js';
import { checkDatabaseSpace } from './database-space.js';

const AGENTS_DIR_NAME = 'agents';
const EVALS_DIR_NAME = 'evals';
const SESSION_EXPORTS_DIR_NAME = '.session-exports';
const TRACE_EXPORTS_DIR_NAME = '.trace-exports';
const WORKSPACE_DIR_NAME = 'workspace';
const PROMPT_DUMP_FILE_NAME = 'last_prompt.jsonl';
const CRITICAL_FREE_SPACE_BYTES = 100 * 1024 * 1024;
const STALE_WORKSPACE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const TEMP_MEDIA_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const RUN_LOG_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const ORPHANED_EXPORT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const PROMPT_DUMP_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SESSION_COMPACTION_IDLE_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const EMPTY_SESSION_MAX_AGE_MS = 48 * 60 * 60 * 1000;
const EPHEMERAL_EVAL_SESSION_RE = /(?:^|[-_/])(?:eval|locomo)(?:[-_/]|$)/i;

interface CleanupCandidate {
  path: string;
  displayPath: string;
  sizeBytes: number;
  ageMs: number;
}

interface WorkspaceCandidate extends CleanupCandidate {
  workspaceId: string;
  gitBacked: boolean;
}

interface SessionSnapshot {
  id: string;
  agentId: string;
  channelId: string;
  chatbotId: string | null;
  model: string | null;
  enableRag: boolean;
  messageCount: number;
  lastActive: string;
  lastActiveMs: number | null;
}

interface EmptySessionSnapshot {
  id: string;
  lastActive: string;
  lastActiveMs: number | null;
}

interface EphemeralEvalSessionSnapshot extends EmptySessionSnapshot {
  agentId: string | null;
  channelId: string;
}

interface SessionDatabaseSnapshot {
  currentSessions: SessionSnapshot[];
  allSessionKeys: Set<string>;
  emptySessions: EmptySessionSnapshot[];
  ephemeralEvalSessions: EphemeralEvalSessionSnapshot[];
}

interface ExportCandidateShell {
  path: string;
  displayPath: string;
  ageMs: number;
}

class HygieneRunContext {
  private _snapshot: SessionDatabaseSnapshot | null = null;
  private _snapshotError: unknown = null;
  private _snapshotLoaded = false;
  private _diskState: { freeBytes: number | null; critical: boolean } | null =
    null;

  getSnapshot(): SessionDatabaseSnapshot {
    if (!this._snapshotLoaded) {
      try {
        this._snapshot = loadSessionSnapshotFromDatabase();
      } catch (error) {
        this._snapshotError = error;
      }
      this._snapshotLoaded = true;
    }
    if (this._snapshotError) throw this._snapshotError;
    if (!this._snapshot)
      throw new Error('Session snapshot is unexpectedly null');
    return this._snapshot;
  }

  getDiskState(): { freeBytes: number | null; critical: boolean } {
    if (!this._diskState) {
      this._diskState = readCriticalDiskState();
    }
    return this._diskState;
  }
}

function safeFilePart(raw: string): string {
  const normalized = raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return normalized || 'session';
}

function formatAge(ageMs: number): string {
  return formatDuration(ageMs / 1000);
}

function sumCandidateBytes(candidates: CleanupCandidate[]): number {
  return candidates.reduce((sum, candidate) => sum + candidate.sizeBytes, 0);
}

function maxCandidateAgeMs(candidates: CleanupCandidate[]): number {
  return candidates.reduce(
    (max, candidate) => Math.max(max, candidate.ageMs),
    0,
  );
}

function removeCleanupPath(targetPath: string): void {
  fs.rmSync(targetPath, { recursive: true, force: true });
}

function buildCleanupFix(params: {
  summary: string;
  candidates: CleanupCandidate[];
  requiresApproval?: boolean;
}): DiagFix {
  return {
    summary: params.summary,
    requiresApproval: params.requiresApproval === true,
    apply: async () => {
      for (const candidate of params.candidates) {
        removeCleanupPath(candidate.path);
      }
    },
  };
}

function readCriticalDiskState(): {
  freeBytes: number | null;
  critical: boolean;
} {
  const freeBytes = readDiskFreeBytes(DATA_DIR);
  return {
    freeBytes,
    critical: freeBytes != null && freeBytes < CRITICAL_FREE_SPACE_BYTES,
  };
}

function openReadonlyDatabase(): Database.Database {
  return new Database(DB_PATH, {
    readonly: true,
    fileMustExist: true,
  });
}

function openWritableDatabase(): Database.Database {
  return new Database(DB_PATH, {
    fileMustExist: true,
  });
}

const ALLOWED_PRAGMA_TABLES = new Set(['sessions']);

function databaseHasColumn(
  db: Database.Database,
  tableName: string,
  columnName: string,
): boolean {
  if (!ALLOWED_PRAGMA_TABLES.has(tableName)) {
    throw new Error(`Unexpected table: ${tableName}`);
  }
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{
    name?: string;
  }>;
  return rows.some((row) => row.name === columnName);
}

function loadSessionSnapshotFromDatabase(): SessionDatabaseSnapshot {
  const db = openReadonlyDatabase();
  try {
    const currentSessionSql = databaseHasColumn(db, 'sessions', 'is_current')
      ? `SELECT id, agent_id, channel_id, chatbot_id, model, enable_rag, message_count, last_active
           FROM sessions
          WHERE is_current = 1`
      : `SELECT id, agent_id, channel_id, chatbot_id, model, enable_rag, message_count, last_active
           FROM sessions`;
    const currentSessionRows = db.prepare(currentSessionSql).all() as Array<{
      id: string;
      agent_id: string;
      channel_id: string;
      chatbot_id: string | null;
      model: string | null;
      enable_rag: number;
      message_count: number;
      last_active: string;
    }>;
    const allSessionRows = db
      .prepare('SELECT id FROM sessions')
      .all() as Array<{ id: string }>;

    const unstartedSessionRows = db
      .prepare(
        `SELECT id, last_active
           FROM sessions s
          WHERE NOT EXISTS (
            SELECT 1
              FROM messages m
             WHERE m.session_id = s.id
               AND m.role = 'user'
          )`,
      )
      .all() as Array<{ id: string; last_active: string }>;
    // Candidate selection is intentionally broader than the token regex used
    // for agent-wide cleanup so stale session-scoped rows are still pruned
    // without treating names like "evaluation-helper" as disposable agents.
    const ephemeralEvalRows = db
      .prepare(
        `SELECT id, agent_id, channel_id, last_active
           FROM sessions
          WHERE lower(COALESCE(agent_id, '')) LIKE '%eval%'
             OR lower(COALESCE(agent_id, '')) LIKE '%locomo%'
             OR lower(id) LIKE '%eval%'
             OR lower(id) LIKE '%locomo%'
             OR lower(channel_id) LIKE '%eval%'
             OR lower(channel_id) LIKE '%locomo%'`,
      )
      .all() as Array<{
      id: string;
      agent_id: string | null;
      channel_id: string;
      last_active: string;
    }>;

    return {
      currentSessions: currentSessionRows.map((row) => {
        const lastActiveMs = Date.parse(row.last_active);
        return {
          id: row.id,
          agentId: row.agent_id,
          channelId: row.channel_id,
          chatbotId: row.chatbot_id,
          model: row.model,
          enableRag: Number(row.enable_rag || 0) > 0,
          messageCount: Math.max(0, Math.floor(row.message_count || 0)),
          lastActive: row.last_active,
          lastActiveMs: Number.isFinite(lastActiveMs) ? lastActiveMs : null,
        };
      }),
      allSessionKeys: new Set(
        allSessionRows.map((row) => safeFilePart(String(row.id || ''))),
      ),
      emptySessions: unstartedSessionRows.map((row) => {
        const lastActiveMs = Date.parse(row.last_active);
        return {
          id: row.id,
          lastActive: row.last_active,
          lastActiveMs: Number.isFinite(lastActiveMs) ? lastActiveMs : null,
        };
      }),
      ephemeralEvalSessions: ephemeralEvalRows.map((row) => {
        const lastActiveMs = Date.parse(row.last_active);
        return {
          id: row.id,
          agentId: row.agent_id,
          channelId: row.channel_id,
          lastActive: row.last_active,
          lastActiveMs: Number.isFinite(lastActiveMs) ? lastActiveMs : null,
        };
      }),
    };
  } finally {
    db.close();
  }
}

function readDirEntries(dirPath: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
}

function listEphemeralEvalDirectoryCandidates(
  sessionNames: Set<string>,
  nowMs = Date.now(),
): CleanupCandidate[] {
  const candidates: CleanupCandidate[] = [];
  for (const rootPath of [
    path.join(DATA_DIR, 'sessions'),
    path.join(DATA_DIR, 'audit'),
  ]) {
    for (const entry of readDirEntries(rootPath)) {
      if (
        !sessionNames.has(entry.name) &&
        !EPHEMERAL_EVAL_SESSION_RE.test(entry.name)
      )
        continue;
      const entryPath = path.join(rootPath, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(entryPath);
      } catch {
        continue;
      }
      const ageMs = Math.max(0, nowMs - stat.mtimeMs);
      if (ageMs < EMPTY_SESSION_MAX_AGE_MS) continue;
      candidates.push({
        path: entryPath,
        displayPath: shortenHomePath(entryPath),
        sizeBytes: stat.isDirectory() ? readDirSize(entryPath) : stat.size,
        ageMs,
      });
    }
  }
  return candidates;
}

function deleteEphemeralEvalSessionData(
  sessions: EphemeralEvalSessionSnapshot[],
): number {
  if (sessions.length === 0) return 0;
  const db = openWritableDatabase();
  try {
    const deleteBySessionId = [
      'approvals',
      'audit_events',
      'audit_log',
      'messages',
      'request_log',
      'semantic_memories',
      'skill_observations',
      'usage_events',
    ].map((tableName) =>
      db.prepare(`DELETE FROM ${tableName} WHERE session_id = ?`),
    );
    const deleteBranches = db.prepare(
      'DELETE FROM session_branches WHERE session_id = ? OR parent_session_id = ?',
    );
    const deleteSession = db.prepare('DELETE FROM sessions WHERE id = ?');
    const deleteCanonicalById = db.prepare(
      'DELETE FROM canonical_sessions WHERE canonical_id = ?',
    );
    const deleteCanonicalByAgent = db.prepare(
      'DELETE FROM canonical_sessions WHERE agent_id = ?',
    );
    const deleteMessagesByAgent = db.prepare(
      'DELETE FROM messages WHERE agent_id = ?',
    );
    const transaction = db.transaction(
      (rows: EphemeralEvalSessionSnapshot[]) => {
        const ephemeralAgentIds = new Set<string>();
        let deleted = 0;
        for (const session of rows) {
          for (const statement of deleteBySessionId) {
            statement.run(session.id);
          }
          deleteBranches.run(session.id, session.id);
          deleteCanonicalById.run(session.id);
          if (
            session.agentId &&
            EPHEMERAL_EVAL_SESSION_RE.test(session.agentId)
          ) {
            ephemeralAgentIds.add(session.agentId);
          }
          deleted += deleteSession.run(session.id).changes;
        }
        for (const agentId of ephemeralAgentIds) {
          deleteCanonicalByAgent.run(agentId);
          deleteMessagesByAgent.run(agentId);
        }
        return deleted;
      },
    );
    return transaction(sessions);
  } finally {
    db.close();
  }
}

function listManagedTempMediaCandidates(
  nowMs = Date.now(),
): CleanupCandidate[] {
  const rootDir = os.tmpdir();
  const candidates: CleanupCandidate[] = [];

  for (const entry of readDirEntries(rootDir)) {
    if (!isManagedTempMediaDirName(entry.name)) continue;

    const entryPath = path.join(rootDir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(entryPath);
    } catch {
      continue;
    }

    const ageMs = Math.max(0, nowMs - stat.mtimeMs);
    if (ageMs < TEMP_MEDIA_MAX_AGE_MS) continue;
    const sizeBytes = stat.isDirectory() ? readDirSize(entryPath) : stat.size;
    candidates.push({
      path: entryPath,
      displayPath: shortenHomePath(entryPath),
      sizeBytes,
      ageMs,
    });
  }

  return candidates;
}

function listFinishedEvalRunCandidates(nowMs = Date.now()): CleanupCandidate[] {
  const baseDir = path.join(DATA_DIR, EVALS_DIR_NAME);
  const candidates: CleanupCandidate[] = [];

  for (const entry of readDirEntries(baseDir)) {
    if (!entry.isDirectory()) continue;
    const runDir = path.join(baseDir, entry.name);
    const metaPath = path.join(runDir, 'run.json');
    if (!fs.existsSync(metaPath)) continue;

    let finishedAtMs: number | null = null;
    try {
      const raw = fs.readFileSync(metaPath, 'utf-8');
      const parsed = JSON.parse(raw) as { finishedAt?: string | null };
      const finishedAt = String(parsed.finishedAt || '').trim();
      if (finishedAt) {
        const parsedMs = Date.parse(finishedAt);
        finishedAtMs = Number.isFinite(parsedMs) ? parsedMs : null;
      }
    } catch {
      continue;
    }
    if (finishedAtMs == null) continue;

    const ageMs = Math.max(0, nowMs - finishedAtMs);
    if (ageMs < RUN_LOG_MAX_AGE_MS) continue;
    candidates.push({
      path: runDir,
      displayPath: shortenHomePath(runDir),
      sizeBytes: readDirSize(runDir),
      ageMs,
    });
  }

  return candidates;
}

function listPotentialStaleWorkspaceCandidates(
  configuredWorkspaceIds: Set<string>,
  nowMs = Date.now(),
): WorkspaceCandidate[] {
  const agentsRoot = path.join(DATA_DIR, AGENTS_DIR_NAME);
  const candidates: WorkspaceCandidate[] = [];

  for (const entry of readDirEntries(agentsRoot)) {
    if (!entry.isDirectory()) continue;
    if (configuredWorkspaceIds.has(entry.name)) continue;

    const rootPath = path.join(agentsRoot, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(rootPath);
    } catch {
      continue;
    }
    const ageMs = Math.max(0, nowMs - stat.mtimeMs);
    if (ageMs < STALE_WORKSPACE_MAX_AGE_MS) continue;

    const workspacePath = path.join(rootPath, WORKSPACE_DIR_NAME);
    candidates.push({
      path: rootPath,
      displayPath: shortenHomePath(rootPath),
      sizeBytes: readDirSize(rootPath),
      ageMs,
      workspaceId: entry.name,
      gitBacked: fs.existsSync(path.join(workspacePath, '.git')),
    });
  }

  return candidates;
}

function listPotentialOrphanedExportCandidates(
  nowMs = Date.now(),
): ExportCandidateShell[] {
  const agentsRoot = path.join(DATA_DIR, AGENTS_DIR_NAME);
  const candidates: ExportCandidateShell[] = [];

  for (const entry of readDirEntries(agentsRoot)) {
    if (!entry.isDirectory()) continue;
    const workspacePath = path.join(agentsRoot, entry.name, WORKSPACE_DIR_NAME);
    for (const exportDirName of [
      SESSION_EXPORTS_DIR_NAME,
      TRACE_EXPORTS_DIR_NAME,
    ]) {
      const exportRoot = path.join(workspacePath, exportDirName);
      for (const exportEntry of readDirEntries(exportRoot)) {
        if (!exportEntry.isDirectory()) continue;
        const exportPath = path.join(exportRoot, exportEntry.name);
        let stat: fs.Stats;
        try {
          stat = fs.statSync(exportPath);
        } catch {
          continue;
        }
        const ageMs = Math.max(0, nowMs - stat.mtimeMs);
        if (ageMs < ORPHANED_EXPORT_MAX_AGE_MS) continue;
        candidates.push({
          path: exportPath,
          displayPath: shortenHomePath(exportPath),
          ageMs,
        });
      }
    }
  }

  return candidates;
}

function resolveExportCandidateSizes(
  shells: ExportCandidateShell[],
): CleanupCandidate[] {
  return shells.map((shell) => ({
    ...shell,
    sizeBytes: readDirSize(shell.path),
  }));
}

function readPromptDumpCandidate(nowMs = Date.now()): CleanupCandidate | null {
  const promptDumpPath = path.join(DATA_DIR, PROMPT_DUMP_FILE_NAME);
  if (!fs.existsSync(promptDumpPath)) return null;

  let stat: fs.Stats;
  try {
    stat = fs.statSync(promptDumpPath);
  } catch {
    return null;
  }

  const ageMs = Math.max(0, nowMs - stat.mtimeMs);
  if (ageMs < PROMPT_DUMP_MAX_AGE_MS) return null;
  return {
    path: promptDumpPath,
    displayPath: shortenHomePath(promptDumpPath),
    sizeBytes: stat.size,
    ageMs,
  };
}

function formatCleanupMessage(params: {
  count: number;
  totalBytes: number;
  oldestAgeMs: number;
  freeBytes?: number | null;
  note: string;
}): string {
  const parts = [
    `${params.count} ${pluralize(params.count, 'item', 'items')}`,
    `${formatBytes(params.totalBytes)} reclaimable`,
    `oldest ${formatAge(params.oldestAgeMs)}`,
    params.note,
  ];
  if (params.freeBytes != null) {
    parts.push(`${formatBytes(params.freeBytes)} free`);
  }
  return parts.join(', ');
}

export async function checkStaleWorkspaces(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  const configuredWorkspaceIds = new Set(
    listAgents().map((agent) =>
      safeFilePart(resolveAgentWorkspaceId(agent.id)),
    ),
  );
  const potentialCandidates = listPotentialStaleWorkspaceCandidates(
    configuredWorkspaceIds,
  );

  if (potentialCandidates.length === 0) {
    return [
      makeResult(
        'disk',
        'Stale workspaces',
        'ok',
        `No orphaned workspace directories older than ${formatAge(STALE_WORKSPACE_MAX_AGE_MS)}`,
      ),
    ];
  }

  let snapshot: SessionDatabaseSnapshot;
  try {
    snapshot = ctx.getSnapshot();
  } catch (error) {
    return [
      makeResult(
        'disk',
        'Stale workspaces',
        'error',
        `Cannot verify orphaned workspaces without ${shortenHomePath(DB_PATH)} (${errorMessage(error)})`,
      ),
    ];
  }

  const activeWorkspaceIds = new Set(
    snapshot.currentSessions.map((session) =>
      safeFilePart(resolveAgentWorkspaceId(session.agentId)),
    ),
  );
  const staleCandidates = potentialCandidates.filter(
    (candidate) => !activeWorkspaceIds.has(candidate.workspaceId),
  );

  if (staleCandidates.length === 0) {
    return [
      makeResult(
        'disk',
        'Stale workspaces',
        'ok',
        'No orphaned workspace directories outside configured agents and active sessions',
      ),
    ];
  }

  const { freeBytes, critical } = ctx.getDiskState();
  const safeCandidates = staleCandidates.filter(
    (candidate) => !candidate.gitBacked,
  );
  const riskyCandidates = staleCandidates.filter(
    (candidate) => candidate.gitBacked,
  );
  const results: DiagResult[] = [];

  if (safeCandidates.length > 0) {
    results.push(
      makeResult(
        'disk',
        'Stale workspaces',
        critical ? 'error' : 'warn',
        formatCleanupMessage({
          count: safeCandidates.length,
          totalBytes: sumCandidateBytes(safeCandidates),
          oldestAgeMs: maxCandidateAgeMs(safeCandidates),
          freeBytes,
          note: 'orphaned workspace directories are outside configured agents and active sessions',
        }),
        buildCleanupFix({
          summary: `Remove ${safeCandidates.length} orphaned workspace ${pluralize(safeCandidates.length, 'directory', 'directories')}`,
          candidates: safeCandidates,
          requiresApproval: critical,
        }),
      ),
    );
  }

  if (riskyCandidates.length > 0) {
    results.push(
      makeResult(
        'disk',
        'Git-backed stale workspaces',
        'error',
        formatCleanupMessage({
          count: riskyCandidates.length,
          totalBytes: sumCandidateBytes(riskyCandidates),
          oldestAgeMs: maxCandidateAgeMs(riskyCandidates),
          freeBytes,
          note: 'orphaned workspace directories contain .git and require approval',
        }),
        buildCleanupFix({
          summary: `Remove ${riskyCandidates.length} git-backed orphaned workspace ${pluralize(riskyCandidates.length, 'directory', 'directories')}`,
          candidates: riskyCandidates,
          requiresApproval: true,
        }),
      ),
    );
  }

  return results;
}

export async function checkOldTempMedia(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  const candidates = listManagedTempMediaCandidates();
  if (candidates.length === 0) {
    return [
      makeResult(
        'disk',
        'Old temp media',
        'ok',
        `No managed temp media older than ${formatAge(TEMP_MEDIA_MAX_AGE_MS)}`,
      ),
    ];
  }

  const { freeBytes, critical } = ctx.getDiskState();
  return [
    makeResult(
      'disk',
      'Old temp media',
      critical ? 'error' : 'warn',
      formatCleanupMessage({
        count: candidates.length,
        totalBytes: sumCandidateBytes(candidates),
        oldestAgeMs: maxCandidateAgeMs(candidates),
        freeBytes,
        note: 'managed temp media directories are safe to prune',
      }),
      buildCleanupFix({
        summary: `Delete ${candidates.length} managed temp media ${pluralize(candidates.length, 'entry', 'entries')}`,
        candidates,
        requiresApproval: critical,
      }),
    ),
  ];
}

export async function checkOldRunLogs(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  const candidates = listFinishedEvalRunCandidates();
  if (candidates.length === 0) {
    return [
      makeResult(
        'disk',
        'Old run logs',
        'ok',
        `No finished run logs older than ${formatAge(RUN_LOG_MAX_AGE_MS)}`,
      ),
    ];
  }

  const { freeBytes, critical } = ctx.getDiskState();
  return [
    makeResult(
      'disk',
      'Old run logs',
      critical ? 'error' : 'warn',
      formatCleanupMessage({
        count: candidates.length,
        totalBytes: sumCandidateBytes(candidates),
        oldestAgeMs: maxCandidateAgeMs(candidates),
        freeBytes,
        note: 'finished eval run directories are safe to prune',
      }),
      buildCleanupFix({
        summary: `Prune ${candidates.length} finished run log ${pluralize(candidates.length, 'directory', 'directories')}`,
        candidates,
        requiresApproval: critical,
      }),
    ),
  ];
}

export async function checkSessionCompactionBacklog(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  if (!SESSION_COMPACTION_ENABLED) {
    return [
      makeResult(
        'database',
        'Session compaction backlog',
        'ok',
        'Automatic session compaction is disabled in runtime config',
      ),
    ];
  }

  let snapshot: SessionDatabaseSnapshot;
  try {
    snapshot = ctx.getSnapshot();
  } catch (error) {
    return [
      makeResult(
        'database',
        'Session compaction backlog',
        'error',
        `Cannot inspect session backlog without ${shortenHomePath(DB_PATH)} (${errorMessage(error)})`,
      ),
    ];
  }

  const nowMs = Date.now();

  if (SESSION_COMPACTION_THRESHOLD < 20) {
    return [
      makeResult(
        'database',
        'Session compaction backlog',
        'warn',
        `SESSION_COMPACTION_THRESHOLD is ${SESSION_COMPACTION_THRESHOLD} (minimum is 20) — skipping compaction backlog check`,
      ),
    ];
  }

  const threshold = SESSION_COMPACTION_THRESHOLD;
  const backlog = snapshot.currentSessions
    .filter(
      (session) =>
        session.messageCount >= threshold &&
        session.lastActiveMs != null &&
        nowMs - session.lastActiveMs >= SESSION_COMPACTION_IDLE_MAX_AGE_MS,
    )
    .sort((left, right) => right.messageCount - left.messageCount);

  if (backlog.length === 0) {
    return [
      makeResult(
        'database',
        'Session compaction backlog',
        'ok',
        `No idle sessions exceed the ${threshold}-message compaction threshold`,
      ),
    ];
  }

  const oldestBacklogSession = backlog.reduce<SessionSnapshot | null>(
    (oldest, session) => {
      if (session.lastActiveMs == null) return oldest;
      if (
        oldest == null ||
        oldest.lastActiveMs == null ||
        session.lastActiveMs < oldest.lastActiveMs
      ) {
        return session;
      }
      return oldest;
    },
    null,
  );

  const { freeBytes, critical } = ctx.getDiskState();
  return [
    makeResult(
      'database',
      'Session compaction backlog',
      critical ? 'error' : 'warn',
      [
        `${backlog.length} ${pluralize(backlog.length, 'idle session exceeds', 'idle sessions exceed')} the ${threshold}-message threshold`,
        `largest ${backlog[0]?.messageCount ?? threshold} messages`,
        oldestBacklogSession?.lastActive
          ? `oldest activity ${oldestBacklogSession.lastActive}`
          : null,
        freeBytes != null ? `${formatBytes(freeBytes)} free` : null,
      ]
        .filter((part): part is string => Boolean(part))
        .join(', '),
      {
        summary: `Compact ${backlog.length} oversized ${pluralize(backlog.length, 'idle session', 'idle sessions')}`,
        requiresApproval: critical,
        apply: async () => {
          // A session whose compaction fails must not hold back the rest.
          const errors: unknown[] = [];
          for (const session of backlog) {
            const resolved = resolveAgentForRequest({
              agentId: session.agentId,
              model: session.model,
              chatbotId: session.chatbotId,
            });
            await maybeCompactSession({
              sessionId: session.id,
              agentId: resolved.agentId,
              chatbotId: resolved.chatbotId,
              enableRag: session.enableRag,
              model: resolved.model,
              channelId: session.channelId || 'scheduler',
            }).catch((error: unknown) => errors.push(error));
          }
          if (errors.length > 0) {
            throw new Error(
              `Compaction failed for ${errors.length} of ${backlog.length} sessions (first error: ${errorMessage(errors[0])})`,
            );
          }
        },
      },
    ),
  ];
}

export async function checkOrphanedExports(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  const exportCandidates = listPotentialOrphanedExportCandidates();

  if (exportCandidates.length === 0) {
    return [
      makeResult(
        'disk',
        'Orphaned exports',
        'ok',
        `No orphaned session exports older than ${formatAge(ORPHANED_EXPORT_MAX_AGE_MS)}`,
      ),
    ];
  }

  let snapshot: SessionDatabaseSnapshot;
  try {
    snapshot = ctx.getSnapshot();
  } catch (error) {
    return [
      makeResult(
        'disk',
        'Orphaned exports',
        'error',
        `Cannot verify export ownership without ${shortenHomePath(DB_PATH)} (${errorMessage(error)})`,
      ),
    ];
  }

  const orphanedShells = exportCandidates.filter((candidate) => {
    const sessionDirName = path.basename(candidate.path);
    return !snapshot.allSessionKeys.has(sessionDirName);
  });

  if (orphanedShells.length === 0) {
    return [
      makeResult(
        'disk',
        'Orphaned exports',
        'ok',
        `No orphaned session exports older than ${formatAge(ORPHANED_EXPORT_MAX_AGE_MS)}`,
      ),
    ];
  }

  const orphanedExports = resolveExportCandidateSizes(orphanedShells);
  const { freeBytes, critical } = ctx.getDiskState();
  return [
    makeResult(
      'disk',
      'Orphaned exports',
      critical ? 'error' : 'warn',
      formatCleanupMessage({
        count: orphanedExports.length,
        totalBytes: sumCandidateBytes(orphanedExports),
        oldestAgeMs: maxCandidateAgeMs(orphanedExports),
        freeBytes,
        note: 'session export directories no longer match any stored session',
      }),
      buildCleanupFix({
        summary: `Remove ${orphanedExports.length} orphaned export ${pluralize(orphanedExports.length, 'directory', 'directories')}`,
        candidates: orphanedExports,
        requiresApproval: critical,
      }),
    ),
  ];
}

export async function checkStalePromptDump(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  const promptDumpCandidate = readPromptDumpCandidate();

  if (!promptDumpCandidate) {
    return [
      makeResult(
        'disk',
        'Prompt dump',
        'ok',
        `No prompt dump older than ${formatAge(PROMPT_DUMP_MAX_AGE_MS)}`,
      ),
    ];
  }

  const { freeBytes, critical } = ctx.getDiskState();
  return [
    makeResult(
      'disk',
      'Prompt dump',
      critical ? 'error' : 'warn',
      [
        `${promptDumpCandidate.displayPath} is older than ${formatAge(PROMPT_DUMP_MAX_AGE_MS)}`,
        `${formatBytes(promptDumpCandidate.sizeBytes)} reclaimable`,
        freeBytes != null ? `${formatBytes(freeBytes)} free` : null,
      ]
        .filter((part): part is string => Boolean(part))
        .join(', '),
      buildCleanupFix({
        summary: `Remove stale prompt dump at ${promptDumpCandidate.displayPath}`,
        candidates: [promptDumpCandidate],
        requiresApproval: critical,
      }),
    ),
  ];
}

export async function checkEmptySessions(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  let snapshot: SessionDatabaseSnapshot;
  try {
    snapshot = ctx.getSnapshot();
  } catch (error) {
    return [
      makeResult(
        'database',
        'Unstarted sessions',
        'error',
        `Cannot inspect sessions without ${shortenHomePath(DB_PATH)} (${errorMessage(error)})`,
      ),
    ];
  }

  const nowMs = Date.now();
  const stale = snapshot.emptySessions.filter(
    (session) =>
      session.lastActiveMs != null &&
      nowMs - session.lastActiveMs >= EMPTY_SESSION_MAX_AGE_MS,
  );

  if (stale.length === 0) {
    return [
      makeResult(
        'database',
        'Unstarted sessions',
        'ok',
        `No unstarted sessions older than ${formatAge(EMPTY_SESSION_MAX_AGE_MS)}`,
      ),
    ];
  }

  const oldestSession = stale.reduce<EmptySessionSnapshot | null>(
    (oldest, session) => {
      if (session.lastActiveMs == null) return oldest;
      if (
        oldest == null ||
        oldest.lastActiveMs == null ||
        session.lastActiveMs < oldest.lastActiveMs
      ) {
        return session;
      }
      return oldest;
    },
    null,
  );

  return [
    makeResult(
      'database',
      'Unstarted sessions',
      'warn',
      [
        `${stale.length} ${pluralize(stale.length, 'session has', 'sessions have')} no user messages and ${pluralize(stale.length, 'is', 'are')} older than ${formatAge(EMPTY_SESSION_MAX_AGE_MS)}`,
        oldestSession?.lastActive
          ? `oldest activity ${oldestSession.lastActive}`
          : null,
      ]
        .filter((part): part is string => Boolean(part))
        .join(', '),
      {
        summary: `Delete ${stale.length} unstarted ${pluralize(stale.length, 'session', 'sessions')}`,
        requiresApproval: false,
        apply: async () => {
          for (const session of stale) {
            deleteSessionData(session.id);
          }
        },
      },
    ),
  ];
}

export async function checkEphemeralEvalArtifacts(
  ctx: HygieneRunContext = new HygieneRunContext(),
): Promise<DiagResult[]> {
  let snapshot: SessionDatabaseSnapshot;
  try {
    snapshot = ctx.getSnapshot();
  } catch (error) {
    return [
      makeResult(
        'database',
        'Ephemeral eval artifacts',
        'error',
        `Cannot inspect eval sessions without ${shortenHomePath(DB_PATH)} (${errorMessage(error)})`,
      ),
    ];
  }

  const nowMs = Date.now();
  const staleSessions = snapshot.ephemeralEvalSessions.filter(
    (session) =>
      session.lastActiveMs != null &&
      nowMs - session.lastActiveMs >= EMPTY_SESSION_MAX_AGE_MS,
  );
  const directoryCandidates = listEphemeralEvalDirectoryCandidates(
    new Set(staleSessions.map((session) => sessionDirectoryName(session.id))),
    nowMs,
  );

  if (staleSessions.length === 0 && directoryCandidates.length === 0) {
    return [
      makeResult(
        'database',
        'Ephemeral eval artifacts',
        'ok',
        `No eval/locomo sessions or directories older than ${formatAge(EMPTY_SESSION_MAX_AGE_MS)}`,
      ),
    ];
  }

  const oldestSession =
    staleSessions.reduce<EphemeralEvalSessionSnapshot | null>(
      (oldest, session) => {
        if (session.lastActiveMs == null) return oldest;
        if (
          oldest == null ||
          oldest.lastActiveMs == null ||
          session.lastActiveMs < oldest.lastActiveMs
        ) {
          return session;
        }
        return oldest;
      },
      null,
    );
  const oldestDirectoryAgeMs =
    directoryCandidates.length > 0 ? maxCandidateAgeMs(directoryCandidates) : 0;
  const oldestAgeMs = Math.max(
    oldestSession?.lastActiveMs != null
      ? Math.max(0, nowMs - oldestSession.lastActiveMs)
      : 0,
    oldestDirectoryAgeMs,
  );

  return [
    makeResult(
      'database',
      'Ephemeral eval artifacts',
      'warn',
      [
        `${staleSessions.length} stale eval/locomo ${pluralize(staleSessions.length, 'session', 'sessions')}`,
        `${directoryCandidates.length} matching ${pluralize(directoryCandidates.length, 'directory', 'directories')}`,
        oldestAgeMs > 0 ? `oldest ${formatAge(oldestAgeMs)}` : null,
      ]
        .filter((part): part is string => Boolean(part))
        .join(', '),
      {
        summary: `Delete ${staleSessions.length} eval/locomo ${pluralize(staleSessions.length, 'session', 'sessions')} and ${directoryCandidates.length} matching ${pluralize(directoryCandidates.length, 'directory', 'directories')}`,
        requiresApproval: false,
        apply: async () => {
          deleteEphemeralEvalSessionData(staleSessions);
          for (const candidate of directoryCandidates) {
            removeCleanupPath(candidate.path);
          }
        },
      },
    ),
  ];
}

export function resourceHygieneDoctorChecks(): DoctorCheck[] {
  const ctx = new HygieneRunContext();
  return [
    {
      category: 'disk',
      label: 'Stale workspaces',
      run: () => checkStaleWorkspaces(ctx),
    },
    {
      category: 'disk',
      label: 'Old temp media',
      run: () => checkOldTempMedia(ctx),
    },
    {
      category: 'disk',
      label: 'Old run logs',
      run: () => checkOldRunLogs(ctx),
    },
    {
      category: 'database',
      label: 'Session compaction backlog',
      run: () => checkSessionCompactionBacklog(ctx),
    },
    {
      category: 'disk',
      label: 'Orphaned exports',
      run: () => checkOrphanedExports(ctx),
    },
    {
      category: 'disk',
      label: 'Stale prompt dump',
      run: () => checkStalePromptDump(ctx),
    },
    {
      category: 'database',
      label: 'Unstarted sessions',
      run: () => checkEmptySessions(ctx),
    },
    {
      category: 'database',
      label: 'Ephemeral eval artifacts',
      run: () => checkEphemeralEvalArtifacts(ctx),
    },
    { category: 'database', label: 'Database space', run: checkDatabaseSpace },
  ];
}
