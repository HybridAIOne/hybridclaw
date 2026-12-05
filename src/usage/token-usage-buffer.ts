/**
 * Async buffered token-usage recording.
 *
 * Producer-consumer pipeline that decouples model invocations from the
 * synchronous chargeback/SQLite write path. Producers call
 * {@link enqueueTokenUsage} from the request hot-path; a periodic flush
 * task drains the queue, batches inserts into a single SQLite transaction,
 * and emits a `usage.batch_flushed` event onto the existing tamper-evident
 * audit hash-chain so the chargeback feed remains attestable.
 *
 * Inspired by CoPaw PR #3766 (asynchronous buffered token usage recording).
 *
 * Integration points:
 *   - {@link recordUsageEventBatch} — batched SQLite writer
 *   - {@link recordAuditEvent}      — appends to the per-session hash chain
 *   - hybridai chargeback consumes the populated `usage_events` table.
 */

import { createHash, randomUUID } from 'node:crypto';
import { errorMessage } from '@hybridclaw/shared/errors';
import { primaryTokenUsage } from '@hybridclaw/shared/token-usage';
import {
  makeAuditRunId,
  recordAuditEventStrict,
} from '../audit/audit-events.js';
import { logger } from '../logger.js';
import {
  listUsageEventsByBatchId,
  normalizeUsageCost,
  recordUsageEventBatch,
  resolveSessionIdCompat,
} from '../memory/db.js';
import type { UsageAttribution } from '../memory/usage.js';
import type { ModelRoutingZone } from '../providers/model-routing.js';
import type { TokenUsageStats } from '../types/usage.js';
import { normalizeNonNegativeInteger } from '../utils/number-normalization.js';
import { toInclusiveInputTokens } from './cache-accounting.js';

export interface TokenUsageEvent extends UsageAttribution {
  sessionId: string;
  agentId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  toolCalls?: number;
  costUsd?: number;
  routeTier?: string;
  routeZone?: ModelRoutingZone;
  routeReason?: string;
  escalated?: boolean;
  /** ISO-8601 timestamp; auto-generated if omitted. */
  timestamp?: string;
  /** Optional run context to thread the batch audit event. */
  auditRunId?: string;
}

export function readCacheTokenUsage(
  tokenUsage?: Pick<
    TokenUsageStats,
    'apiCacheUsageAvailable' | 'apiCacheReadTokens' | 'apiCacheWriteTokens'
  > &
    Pick<TokenUsageStats, 'modelUsage'>,
): Pick<TokenUsageEvent, 'cacheReadTokens' | 'cacheWriteTokens'> {
  if (tokenUsage?.modelUsage)
    tokenUsage = primaryTokenUsage(tokenUsage as TokenUsageStats);
  if (!tokenUsage?.apiCacheUsageAvailable) return {};
  return {
    cacheReadTokens: tokenUsage.apiCacheReadTokens,
    cacheWriteTokens: tokenUsage.apiCacheWriteTokens,
  };
}

export interface StartTokenUsageBufferOptions {
  flushIntervalMs?: number;
  maxBatchSize?: number;
  maxQueueSize?: number;
}

export interface TokenUsageBufferStats {
  started: boolean;
  queueSize: number;
  totalDropped: number;
  lastError: string | null;
}

const DEFAULT_FLUSH_INTERVAL_MS = 5_000;
const DEFAULT_MAX_BATCH_SIZE = 100;
const DEFAULT_MAX_QUEUE_SIZE = 10_000;
const MIN_SESSION_QUEUE_SIZE = 2;
const MIN_FLUSH_INTERVAL_MS = 250;

interface BufferState {
  queue: TokenUsageEvent[];
  flushTimer: NodeJS.Timeout | null;
  flushIntervalMs: number;
  maxBatchSize: number;
  maxQueueSize: number;
  maxSessionQueueSize: number;
  totalDropped: number;
  lastError: string | null;
  started: boolean;
}

export interface TokenUsageBatchHashRow {
  sessionId: string;
  agentId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  toolCalls: number;
  costUsd: number;
  timestamp: string;
  batchId: string;
}

interface PreparedUsageEvent extends TokenUsageBatchHashRow, UsageAttribution {
  id: string;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  auditRunId?: string;
  batchHash: string;
}

interface PreparedUsageBatchGroup {
  sessionId: string;
  batchId: string;
  batchHash: string;
  events: PreparedUsageEvent[];
  auditRunId?: string;
}

export interface TokenUsageBatchVerificationResult {
  ok: boolean;
  batchId: string;
  rowCount: number;
  expectedHash: string | null;
  actualHash: string | null;
  errors: string[];
}

const state: BufferState = {
  queue: [],
  flushTimer: null,
  flushIntervalMs: DEFAULT_FLUSH_INTERVAL_MS,
  maxBatchSize: DEFAULT_MAX_BATCH_SIZE,
  maxQueueSize: DEFAULT_MAX_QUEUE_SIZE,
  maxSessionQueueSize: computeMaxSessionQueueSize(DEFAULT_MAX_QUEUE_SIZE),
  totalDropped: 0,
  lastError: null,
  started: false,
};

/**
 * Start the periodic flush timer. Idempotent; subsequent calls are no-ops
 * unless {@link stopTokenUsageBuffer} is invoked first.
 */
export function startTokenUsageBuffer(
  opts?: StartTokenUsageBufferOptions,
): void {
  if (state.started) return;

  state.flushIntervalMs = Math.max(
    MIN_FLUSH_INTERVAL_MS,
    opts?.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS,
  );
  state.maxBatchSize = Math.max(
    1,
    opts?.maxBatchSize ?? DEFAULT_MAX_BATCH_SIZE,
  );
  state.maxQueueSize = Math.max(
    1,
    opts?.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE,
  );
  state.maxSessionQueueSize = computeMaxSessionQueueSize(state.maxQueueSize);

  state.flushTimer = setInterval(() => {
    void flushTokenUsageBuffer().catch((err) => {
      logger.warn({ err }, 'token_usage: periodic flush failed');
    });
  }, state.flushIntervalMs);
  // Don't keep the event loop alive solely for the flush ticker.
  if (typeof state.flushTimer.unref === 'function') {
    state.flushTimer.unref();
  }
  state.started = true;
  logger.info(
    {
      flushIntervalMs: state.flushIntervalMs,
      maxBatchSize: state.maxBatchSize,
      maxQueueSize: state.maxQueueSize,
      maxSessionQueueSize: state.maxSessionQueueSize,
    },
    'Token usage buffer started',
  );
}

/**
 * Stop the periodic flush timer and drain any remaining events. Safe to
 * call from process shutdown handlers — performs a final flush so chargeback
 * never loses a queued event.
 */
export async function stopTokenUsageBuffer(): Promise<void> {
  if (state.flushTimer) {
    clearInterval(state.flushTimer);
    state.flushTimer = null;
  }
  state.started = false;
  try {
    await flushTokenUsageBuffer();
  } catch (err) {
    logger.warn({ err }, 'token_usage: final flush failed');
  }
  logger.info(
    {
      queueSize: state.queue.length,
      totalDropped: state.totalDropped,
    },
    'Token usage buffer stopped',
  );
}

/**
 * Reset all state. Test-only — not exported via the package barrel.
 */
export function _resetTokenUsageBufferForTests(): void {
  if (state.flushTimer) {
    clearInterval(state.flushTimer);
    state.flushTimer = null;
  }
  state.queue = [];
  state.totalDropped = 0;
  state.lastError = null;
  state.started = false;
  state.flushIntervalMs = DEFAULT_FLUSH_INTERVAL_MS;
  state.maxBatchSize = DEFAULT_MAX_BATCH_SIZE;
  state.maxQueueSize = DEFAULT_MAX_QUEUE_SIZE;
  state.maxSessionQueueSize = computeMaxSessionQueueSize(
    DEFAULT_MAX_QUEUE_SIZE,
  );
}

/**
 * Enqueue a usage event. Synchronous and bounded — never blocks the caller.
 *
 * If the queue is at capacity, the event is dropped and a warning is logged.
 * If enqueuing pushes the queue at or above {@link state.maxBatchSize}, an
 * opportunistic flush is scheduled (without awaiting) so callers don't pay
 * the disk-write cost.
 */
export function enqueueTokenUsage(event: TokenUsageEvent): void {
  const sessionId = event.sessionId?.trim();
  if (!sessionId || !event.agentId?.trim()) {
    // Match recordUsageEvent's silent ignore for invalid inputs.
    return;
  }
  const invalidFields = getInvalidUsageNumericFields(event);
  if (invalidFields.length > 0) {
    logger.warn(
      {
        sessionId: event.sessionId,
        agentId: event.agentId,
        model: event.model,
        invalidFields,
      },
      'token_usage: invalid usage values normalized before persistence',
    );
  }
  if (state.queue.length >= state.maxQueueSize) {
    state.totalDropped += 1;
    logger.warn(
      {
        queueSize: state.queue.length,
        maxQueueSize: state.maxQueueSize,
        sessionId: event.sessionId,
        model: event.model,
      },
      'token_usage: queue full, dropping event',
    );
    return;
  }
  const sessionQueueSize = getSessionQueueSize(sessionId);
  if (sessionQueueSize >= state.maxSessionQueueSize) {
    state.totalDropped += 1;
    logger.warn(
      {
        sessionId,
        model: event.model,
        sessionQueueSize,
        maxSessionQueueSize: state.maxSessionQueueSize,
      },
      'token_usage: session queue full, dropping event',
    );
    return;
  }

  state.queue.push({
    ...event,
    timestamp: event.timestamp || new Date().toISOString(),
  });

  if (state.queue.length >= state.maxBatchSize) {
    void flushTokenUsageBuffer().catch((err) => {
      logger.warn({ err }, 'token_usage: opportunistic flush failed');
    });
  }
}

function computeMaxSessionQueueSize(maxQueueSize: number): number {
  if (maxQueueSize <= MIN_SESSION_QUEUE_SIZE) return maxQueueSize;
  return Math.min(
    maxQueueSize,
    Math.max(MIN_SESSION_QUEUE_SIZE, Math.ceil(maxQueueSize / 4)),
  );
}

function getSessionQueueSize(sessionId: string): number {
  let count = 0;
  for (const queued of state.queue) {
    if (queued.sessionId.trim() === sessionId) count += 1;
  }
  return count;
}

function getInvalidUsageNumericFields(event: TokenUsageEvent): string[] {
  const invalidFields: string[] = [];
  const usageNumbers: Array<keyof TokenUsageEvent> = [
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'totalTokens',
    'toolCalls',
  ];
  for (const field of usageNumbers) {
    const value = event[field];
    if (value === undefined) continue;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < 0 ||
      !Number.isInteger(value)
    ) {
      invalidFields.push(field);
    }
  }
  if (
    event.costUsd !== undefined &&
    (typeof event.costUsd !== 'number' ||
      !Number.isFinite(event.costUsd) ||
      event.costUsd < 0)
  ) {
    invalidFields.push('costUsd');
  }
  return invalidFields;
}

// One flush at a time: it awaits the audit fsync before writing chargeback
// rows, and a later flush (or stop) must not finish ahead of it.
let activeFlush: Promise<void> | null = null;

/**
 * Drain queued events to the SQLite chargeback table and emit one
 * `usage.batch_flushed` audit event per affected session, anchoring the
 * batch into the hash chain. Waits for a flush already in flight first.
 */
export async function flushTokenUsageBuffer(): Promise<void> {
  while (activeFlush) await activeFlush.catch(() => {});
  if (state.queue.length === 0) return;
  activeFlush = flushQueuedUsage();
  try {
    await activeFlush;
  } finally {
    activeFlush = null;
  }
}

async function flushQueuedUsage(): Promise<void> {
  const batch = state.queue.splice(0, state.queue.length);
  try {
    const groups = prepareUsageBatchGroups(batch);
    await emitBatchAuditEvents(groups);
    recordUsageEventBatch(
      groups.flatMap((group) =>
        group.events.map((event) => ({
          userId: event.userId,
          channelKind: event.channelKind,
          tenantId: event.tenantId,
          id: event.id,
          sessionId: event.sessionId,
          agentId: event.agentId,
          model: event.model,
          inputTokens: event.inputTokens,
          outputTokens: event.outputTokens,
          cacheReadTokens: event.cacheReadTokens,
          cacheWriteTokens: event.cacheWriteTokens,
          totalTokens: event.totalTokens,
          toolCalls: event.toolCalls,
          costUsd: event.costUsd,
          timestamp: event.timestamp,
          batchId: event.batchId,
          batchHash: event.batchHash,
        })),
      ),
    );
    state.lastError = null;
  } catch (err) {
    // Re-queue the events at the head so we don't lose them. Bound the
    // re-queue to maxQueueSize so a persistently failing DB doesn't
    // unbounded-grow memory.
    const requeueCount = Math.min(
      batch.length,
      Math.max(0, state.maxQueueSize - state.queue.length),
    );
    if (requeueCount > 0) {
      state.queue = batch.slice(0, requeueCount).concat(state.queue);
    }
    const dropped = batch.length - requeueCount;
    if (dropped > 0) state.totalDropped += dropped;
    state.lastError = errorMessage(err);
    logger.warn(
      {
        err,
        batchSize: batch.length,
        requeued: requeueCount,
        dropped,
      },
      'token_usage: failed to flush batch to chargeback',
    );
    throw err;
  }
}

function usageBatchGroupKey(event: PreparedUsageEvent): string {
  return JSON.stringify([event.sessionId, event.auditRunId || '']);
}

function prepareUsageBatchGroups(
  batch: TokenUsageEvent[],
): PreparedUsageBatchGroup[] {
  const grouped = new Map<string, PreparedUsageEvent[]>();
  for (const queued of batch) {
    const event = toInclusiveInputTokens(queued);
    const sessionId = resolveSessionIdCompat(event.sessionId.trim());
    const agentId = event.agentId.trim();
    if (!sessionId || !agentId) continue;
    const inputTokens = normalizeNonNegativeInteger(event.inputTokens);
    const outputTokens = normalizeNonNegativeInteger(event.outputTokens);
    const totalTokens = normalizeNonNegativeInteger(
      event.totalTokens ?? inputTokens + outputTokens,
    );
    const prepared: PreparedUsageEvent = {
      userId: event.userId,
      channelKind: event.channelKind,
      tenantId: event.tenantId,
      id: randomUUID(),
      sessionId,
      agentId,
      model: event.model.trim() || 'unknown',
      inputTokens,
      outputTokens,
      cacheReadTokens: normalizeNonNegativeInteger(event.cacheReadTokens),
      cacheWriteTokens: normalizeNonNegativeInteger(event.cacheWriteTokens),
      totalTokens,
      toolCalls: normalizeNonNegativeInteger(event.toolCalls),
      costUsd: normalizeUsageCost(event.costUsd),
      timestamp:
        typeof event.timestamp === 'string' && event.timestamp.trim()
          ? event.timestamp.trim()
          : new Date().toISOString(),
      batchId: '',
      batchHash: '',
      auditRunId: event.auditRunId,
    };
    const groupKey = usageBatchGroupKey(prepared);
    const list = grouped.get(groupKey);
    if (list) {
      list.push(prepared);
    } else {
      grouped.set(groupKey, [prepared]);
    }
  }

  const groups: PreparedUsageBatchGroup[] = [];
  for (const events of grouped.values()) {
    const batchId = makeUsageBatchId();
    for (const event of events) {
      event.batchId = batchId;
    }
    const batchHash = computeTokenUsageBatchHash(events);
    for (const event of events) {
      event.batchHash = batchHash;
    }
    groups.push({
      sessionId: events[0]?.sessionId || '',
      batchId,
      batchHash,
      events,
      auditRunId: events[0]?.auditRunId,
    });
  }
  return groups;
}

async function emitBatchAuditEvents(
  groups: PreparedUsageBatchGroup[],
): Promise<void> {
  // Group by session so each affected session's hash chain gets its own
  // batch attestation.
  for (const group of groups) {
    const { batchHash, batchId, events, sessionId } = group;
    const inputTokens = sumUsageNumber(events, (e) => e.inputTokens);
    const outputTokens = sumUsageNumber(events, (e) => e.outputTokens);
    const cacheReadTokens = sumUsageNumber(events, (e) => e.cacheReadTokens);
    const cacheWriteTokens = sumUsageNumber(events, (e) => e.cacheWriteTokens);
    const totalTokens = sumUsageNumber(events, (e) => e.totalTokens);
    const toolCalls = sumUsageNumber(events, (e) => e.toolCalls);
    const costUsd = events.reduce(
      (acc, e) => acc + normalizeUsageCost(e.costUsd),
      0,
    );
    const models = Array.from(new Set(events.map((e) => e.model))).sort();
    const agents = Array.from(new Set(events.map((e) => e.agentId))).sort();
    const runId = group.auditRunId || makeAuditRunId('usage-batch');

    await recordAuditEventStrict({
      sessionId,
      runId,
      event: {
        type: 'usage.batch_flushed',
        batchId,
        eventCount: events.length,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        totalTokens,
        toolCalls,
        costUsd,
        batchHash,
        models,
        agents,
      },
    });
  }
}

function sumUsageNumber(
  events: PreparedUsageEvent[],
  pick: (e: PreparedUsageEvent) => number | undefined,
): number {
  let total = 0;
  for (const event of events) {
    total += normalizeNonNegativeInteger(pick(event));
  }
  return total;
}

function makeUsageBatchId(): string {
  return `usage_${Date.now()}_${randomUUID().slice(0, 8)}`;
}

export function computeTokenUsageBatchHash(
  rows: TokenUsageBatchHashRow[],
): string {
  const canonicalRows = rows
    .map(normalizeTokenUsageBatchHashRow)
    .sort(
      (a, b) =>
        [
          a.sessionId.localeCompare(b.sessionId),
          a.agentId.localeCompare(b.agentId),
          a.model.localeCompare(b.model),
          a.timestamp.localeCompare(b.timestamp),
          a.inputTokens - b.inputTokens,
          a.outputTokens - b.outputTokens,
          a.totalTokens - b.totalTokens,
          a.toolCalls - b.toolCalls,
          a.costUsd - b.costUsd,
          a.batchId.localeCompare(b.batchId),
        ].find((result) => result !== 0) ?? 0,
    );
  const payload = JSON.stringify(
    canonicalRows.map((row) => [
      row.sessionId,
      row.agentId,
      row.model,
      row.inputTokens,
      row.outputTokens,
      row.totalTokens,
      row.toolCalls,
      row.costUsd,
      row.timestamp,
      row.batchId,
    ]),
  );
  return createHash('sha256').update(payload).digest('hex');
}

function normalizeTokenUsageBatchHashRow(
  row: TokenUsageBatchHashRow,
): TokenUsageBatchHashRow {
  const inputTokens = normalizeNonNegativeInteger(row.inputTokens);
  const outputTokens = normalizeNonNegativeInteger(row.outputTokens);
  return {
    sessionId: normalizeRequiredBatchHashString(row.sessionId, 'sessionId'),
    agentId: normalizeRequiredBatchHashString(row.agentId, 'agentId'),
    model: row.model.trim() || 'unknown',
    inputTokens,
    outputTokens,
    totalTokens: normalizeNonNegativeInteger(
      row.totalTokens ?? inputTokens + outputTokens,
    ),
    toolCalls: normalizeNonNegativeInteger(row.toolCalls),
    costUsd: normalizeUsageCost(row.costUsd),
    timestamp: normalizeRequiredBatchHashString(row.timestamp, 'timestamp'),
    batchId: normalizeRequiredBatchHashString(row.batchId, 'batchId'),
  };
}

function normalizeRequiredBatchHashString(
  value: string,
  field: string,
): string {
  if (typeof value !== 'string') {
    throw new Error(`Usage batch hash row ${field} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Usage batch hash row ${field} is required.`);
  }
  return trimmed;
}

export function verifyTokenUsageBatchHash(
  batchId: string,
): TokenUsageBatchVerificationResult {
  const normalizedBatchId = batchId.trim();
  if (!normalizedBatchId) {
    return {
      ok: false,
      batchId: normalizedBatchId,
      rowCount: 0,
      expectedHash: null,
      actualHash: null,
      errors: ['Batch id is required.'],
    };
  }

  const rows = listUsageEventsByBatchId(normalizedBatchId);
  if (rows.length === 0) {
    return {
      ok: false,
      batchId: normalizedBatchId,
      rowCount: 0,
      expectedHash: null,
      actualHash: null,
      errors: [`No usage events found for batch ${normalizedBatchId}.`],
    };
  }

  const hashes = Array.from(
    new Set(
      rows
        .map((row) => row.batchHash?.trim() || '')
        .filter((hash) => hash.length > 0),
    ),
  );
  const actualHash = computeTokenUsageBatchHash(
    rows.map((row) => ({
      sessionId: row.sessionId,
      agentId: row.agentId,
      model: row.model,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      totalTokens: row.totalTokens,
      toolCalls: row.toolCalls,
      costUsd: row.costUsd,
      timestamp: row.timestamp,
      batchId: row.batchId,
    })),
  );
  const errors: string[] = [];
  if (hashes.length === 0) {
    errors.push(`Batch ${normalizedBatchId} has no persisted batch hash.`);
  } else if (hashes.length > 1) {
    errors.push(`Batch ${normalizedBatchId} has multiple persisted hashes.`);
  } else if (hashes[0] !== actualHash) {
    errors.push(`Batch ${normalizedBatchId} hash does not match usage rows.`);
  }

  return {
    ok: errors.length === 0,
    batchId: normalizedBatchId,
    rowCount: rows.length,
    expectedHash: hashes.length === 1 ? hashes[0] : null,
    actualHash,
    errors,
  };
}

export function getTokenUsageBufferStats(): TokenUsageBufferStats {
  return {
    started: state.started,
    queueSize: state.queue.length,
    totalDropped: state.totalDropped,
    lastError: state.lastError,
  };
}
